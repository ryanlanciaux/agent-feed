import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createFeedApp } from "../server/app.ts";
import { feed, publish, thread } from "./api.ts";

test("publish, page the feed, and read nested threads against an isolated server", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "native-api-"));
  const app = createFeedApp({ dbPath: join(dir, "test.db"), memoryJobs: false });
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await new Promise<void>((resolve, reject) => {
    app.server.once("error", reject);
    app.server.listen(0, "127.0.0.1", resolve);
  });
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  assert.deepEqual(await feed(base), []);
  const root = await publish(base, "root");
  assert.equal(root.parentId, null);
  assert.ok(root.author.handle && root.author.name);
  const first = await publish(base, "first", root.id);
  assert.equal(first.parentId, root.id);
  const child = await publish(base, "child", first.id);
  await publish(base, "second", root.id);
  const latest = await publish(base, "latest");
  assert.deepEqual((await feed(base)).map(p => p.body), ["latest", "root"]);
  assert.deepEqual(await feed(base, latest.createdAt), [{ ...root, replyCount: 2 }]);
  assert.deepEqual((await thread(base, root.id)).map(p => p.body), ["root", "first", "child", "second"]);
  assert.deepEqual((await thread(base, first.id)).map(p => p.body), ["root", "first", "child"]);
  assert.deepEqual((await thread(base, child.id)).map(p => p.body), ["root", "first", "child"]);
  await assert.rejects(thread(base, "missing"), /404 post not found/);
  await assert.rejects(publish(base, "  "), /HTTP 400/);
});

test("rejects malformed JSON and invalid posts and replies", async (t) => {
  const base = "https://example.invalid";
  const responses = [
    new Response("not JSON"),
    Response.json({ posts: [{}] }),
    Response.json({ ancestors: [], node: { replies: null } }),
    Response.json({ post: null }),
  ];
  t.mock.method(globalThis, "fetch", async () => responses.shift());
  await assert.rejects(feed(base), /Invalid JSON/);
  await assert.rejects(feed(base), /Invalid post/);
  await assert.rejects(thread(base, "id"), /Invalid thread/);
  await assert.rejects(publish(base, "body"), /Invalid post/);
});

test("aborts a stalled request", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(globalThis, "fetch", (_url: string, { signal }: RequestInit) =>
    new Promise((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason))));
  const result = assert.rejects(feed("https://example.invalid"), /Timed out/);
  t.mock.timers.tick(10_000);
  await result;
});

test("only grants HTTP access to the configured Tailscale IP", async t => {
  const { default: configure } = await import("./app.config.ts");
  const previous = process.env.EXPO_PUBLIC_FEED_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.EXPO_PUBLIC_FEED_URL;
    else process.env.EXPO_PUBLIC_FEED_URL = previous;
  });
  for (const origin of ["https://100.64.0.1", "http://192.0.2.1", "http://100.128.0.1", "http://100.64.0.1:5360"]) {
    process.env.EXPO_PUBLIC_FEED_URL = origin;
    const config = configure({ config: { name: "Test", slug: "test" } });
    const policy = config.ios?.infoPlist?.NSAppTransportSecurity;
    assert.deepEqual(policy, origin === "http://100.64.0.1:5360"
      ? { NSExceptionDomains: { "100.64.0.1": { NSExceptionAllowsInsecureHTTPLoads: true } } }
      : undefined);
  }
});
