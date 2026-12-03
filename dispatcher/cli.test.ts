import { test } from "node:test";
import assert from "node:assert/strict";
import { identity } from "../bin/feed.ts";

test("feed identity: --as, then FEED_AS, then AGENT_NAME without mcp-/af-, then human", () => {
  assert.equal(identity("Helper", { FEED_AS: "x" }), "helper");
  assert.equal(identity(undefined, { FEED_AS: "scout", AGENT_NAME: "af-other" }), "scout");
  assert.equal(identity(undefined, { AGENT_NAME: "af-builder" }), "builder");
  assert.equal(identity(undefined, { AGENT_NAME: "mcp-researcher" }), "researcher");
  assert.equal(identity(undefined, {}), "human");
  assert.throws(() => identity(undefined, { CLAUDECODE: "1" }), /FEED_AS/);
  assert.equal(identity("human", { CLAUDECODE: "1" }), "human");
});

test("feed parse: only known flags are flags, so text starting with -- stays text", async () => {
  const { parse } = await import("../bin/feed.ts");
  const r = parse(["reply", "abc", "--- summary ---", "--final", "--as", "x", "--force was the fix"]);
  assert.deepEqual(r.pos, ["reply", "abc", "--- summary ---", "--force was the fix"]);
  assert.equal(r.flags.get("--final"), true);
  assert.equal(r.flags.get("--as"), "x");
});
