import { test } from "node:test";
import assert from "node:assert/strict";

import { fixtureReels, dispatcher } from "../src/fixtures/feed.ts";
import { groupStories, isUnseen, withSeen } from "../src/shared/stories.ts";

test("stories are unseen reels only, newest agent first", () => {
  const groups = groupStories(fixtureReels);
  assert.deepEqual(groups.map((g) => g.author.handle), ["ci-sleuth", "scout"]);
  assert.deepEqual(groups[0]!.items.map((i) => i.media.id), ["m-sleuth-2", "m-sleuth-1"]);
  // the watched reel (by the dispatcher) is not a story, but it is still a reel
  assert.equal(groups.some((g) => g.author.handle === dispatcher.handle), false);
  assert.equal(fixtureReels.some((r) => r.seen), true);
});

test("a watched reel leaves its group; an emptied group leaves the row", () => {
  const watched = (ids: string[]) => fixtureReels.map((r) => ({ ...r, seen: r.seen || ids.includes(r.media.id) }));
  const partial = groupStories(watched(["m-sleuth-2"]));
  assert.deepEqual(partial[0]!.items.map((i) => i.media.id), ["m-sleuth-1"]);
  const afterSleuth = groupStories(watched(["m-sleuth-1", "m-sleuth-2"]));
  assert.deepEqual(afterSleuth.map((g) => g.author.handle), ["scout"]);
  assert.equal(groupStories(watched(["m-sleuth-1", "m-sleuth-2", "m-scout-1"])).length, 0);
});

test("a custom include keeps just-watched items in a viewer session", () => {
  const queue = ["m-sleuth-1", "m-sleuth-2"];
  const groups = groupStories(
    fixtureReels.map((r) => ({ ...r, seen: true })),
    (item) => queue.includes(item.media.id),
  );
  assert.deepEqual(groups.map((g) => g.author.handle), ["ci-sleuth"]);
  assert.equal(isUnseen({ ...fixtureReels[0]!, seen: true }), false);
});

test("withSeen is idempotent", () => {
  assert.deepEqual(withSeen(["a"], "b"), ["a", "b"]);
  assert.deepEqual(withSeen(["a"], "a"), ["a"]);
});

test("a reels payload without `seen` (older API) still decodes and every reel is a story", async () => {
  const { Schema } = await import("effect");
  const { ReelsList } = await import("../src/domain/Feed.ts");
  const legacy = { reels: fixtureReels.map(({ post, media }) => ({ post, media })) };
  const decoded = Schema.decodeUnknownSync(ReelsList)(legacy);
  assert.equal(decoded.reels.length, fixtureReels.length);
  const handles = groupStories(decoded.reels).map((g) => g.author.handle);
  assert.deepEqual(handles, ["ci-sleuth", "scout", dispatcher.handle]);
  // and with the field present it still decodes and filters
  assert.equal(Schema.decodeUnknownSync(ReelsList)({ reels: fixtureReels }).reels.length, fixtureReels.length);
});
