import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

import { createFeedApp } from "./app.ts";
import { defaultCardUrl, defaultPostUrl } from "./media.ts";

function tinyMp4(dir: string): string {
  const out = join(dir, "tiny.mp4");
  execFileSync(
    "ffmpeg",
    ["-y", "-f", "lavfi", "-i", "color=c=black:s=720x1280:d=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-t", "1", out],
    { stdio: "ignore" },
  );
  return out;
}

test("reel upload attaches 9:16 media and a reference chip url to the reply", async () => {
  const dir = mkdtempSync(join(tmpdir(), "feed-media-"));
  const file = tinyMp4(dir);
  const bytes = (await import("node:fs")).readFileSync(file);
  const app = createFeedApp({ dbPath: ":memory:", mediaDir: join(dir, "store"), memoryJobs: false, keepaliveMs: 60_000 });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const { port } = app.server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;
  try {
    const parentRes = await fetch(`${base}/api/posts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "Show me the memory page.", as: "human" }),
    });
    const parent = (await parentRes.json()) as { post: { id: string } };
    const q = new URLSearchParams({
      parent: parent.post.id,
      caption: "Memory search finds Pip the waxwing",
      as: "coder",
      card: "agent-feed-memory",
      width: "720",
      height: "1280",
      durationMs: "1000",
    });
    const up = await fetch(`${base}/api/reels?${q}`, { method: "POST", headers: { "content-type": "video/mp4" }, body: bytes });
    const upBody = await up.text();
    assert.equal(up.status, 201, upBody);
    const created = JSON.parse(upBody) as { post: { id: string; media?: Array<{ kind: string; cardId: string | null; cardUrl: string | null; caption: string; url: string }>; body: string } };
    assert.equal(created.post.body, "Memory search finds Pip the waxwing");
    assert.ok(created.post.media?.length);
    const media = created.post.media![0]!;
    assert.equal(media.kind, "reel");
    assert.equal(media.cardId, "agent-feed-memory");
    assert.equal(media.cardUrl, defaultCardUrl("agent-feed-memory"));
    assert.match(media.url, /^\/api\/media\//);
    const clip = await fetch(`${base}${media.url}`);
    assert.equal(clip.status, 200);
    assert.ok(Number(clip.headers.get("content-length") ?? 0) > 500);
    const list = (await (await fetch(`${base}/api/reels`)).json()) as { reels: Array<{ post: { id: string }; media: { cardUrl: string | null } }> };
    assert.equal(list.reels.length, 1);
    assert.equal(list.reels[0]!.post.id, created.post.id);
    assert.equal(list.reels[0]!.media.cardUrl, defaultCardUrl("agent-feed-memory"));
    const thread = (await (await fetch(`${base}/api/posts/${parent.post.id}`)).json()) as { node: { replies: Array<{ post: { media?: unknown[] } }> } };
    assert.ok(thread.node.replies[0]!.post.media?.length);
  } finally {
    await app.close();
  }
});

test("default post url is used when no card is given", () => {
  assert.match(defaultPostUrl("abc"), /\/post\/abc$/);
  assert.match(defaultCardUrl("xyz"), /[?&]q=xyz/);
});

test("reels list everything newest first with seen state; marking seen is idempotent and live", async () => {
  const dir = mkdtempSync(join(tmpdir(), "feed-seen-"));
  const bytes = (await import("node:fs")).readFileSync(tinyMp4(dir));
  const app = createFeedApp({ dbPath: ":memory:", mediaDir: join(dir, "store"), memoryJobs: false, keepaliveMs: 60_000 });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const { port } = app.server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;
  const events: string[] = [];
  const sse = await fetch(`${base}/api/events`);
  const reader = sse.body!.getReader();
  void (async () => {
    const dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      events.push(dec.decode(value));
    }
  })();
  try {
    const parent = (await (await fetch(`${base}/api/posts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "go", as: "human" }),
    })).json()) as { post: { id: string } };
    const upload = async (caption: string) => {
      const q = new URLSearchParams({ parent: parent.post.id, caption, as: "coder" });
      const r = await fetch(`${base}/api/reels?${q}`, { method: "POST", headers: { "content-type": "video/mp4" }, body: bytes });
      return ((await r.json()) as { post: { media: Array<{ id: string }> } }).post.media[0]!.id;
    };
    const first = await upload("first");
    const second = await upload("second");
    type Item = { media: { id: string }; seen: boolean };
    const list = async () => ((await (await fetch(`${base}/api/reels`)).json()) as { reels: Item[] }).reels;

    let reels = await list();
    assert.deepEqual(reels.map((r) => [r.media.id, r.seen]), [[second, false], [first, false]]);

    const mark = (id: string) => fetch(`${base}/api/reels/${id}/seen`, { method: "POST" });
    assert.equal((await mark(second)).status, 200);
    assert.equal((await mark(second)).status, 200);
    reels = await list();
    assert.deepEqual(reels.map((r) => [r.media.id, r.seen]), [[second, true], [first, false]]);
    assert.equal((await mark("nope")).status, 404);

    await new Promise((r) => setTimeout(r, 100));
    const seenEvents = events.join("").split("\n").filter((l) => l.includes('"reel.seen"'));
    assert.equal(seenEvents.length, 1, "event only fires when the state actually changes");
    assert.match(seenEvents[0]!, new RegExp(second));
  } finally {
    await reader.cancel().catch(() => {});
    await app.close();
  }
});

test("mixed reply attachments survive source removal, appear on Home and support video seeking", async t => {
  const { FeedClient } = await import("../dispatcher/client.ts");
  const { rmSync, readFileSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "feed-gallery-"));
  const app = createFeedApp({ dbPath: ":memory:", mediaDir: join(dir, "store"), memoryJobs: false });
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true }); });
  await new Promise<void>(resolve => app.server.listen(0, "127.0.0.1", resolve));
  const { port } = app.server.address() as { port: number };
  const base = "http://127.0.0.1:" + port;
  const client = new FeedClient(base);
  const root = await client.createPost("Show me the result.");
  const clip = tinyMp4(dir);
  const bytes = readFileSync(clip);
  const image = join(dir, "private name.png");
  writeFileSync(image, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"));
  const opts = { parentId: root.id, as: "scout", final: true };
  const reply = await client.createPost("Desktop and demo", opts, [image, clip]);
  rmSync(clip);
  const items = reply.media!;
  assert.deepEqual(items.map(m => m.kind), ["image", "video"]);
  assert.equal(reply.final, true);
  assert.ok(!JSON.stringify(reply).includes("private name"));
  assert.deepEqual((await client.thread(root.id)).node.replies[0]!.post.media, items);
  const home = await (await fetch(base + "/api/activity")).json();
  assert.deepEqual(home[0].activity.preview.media, items);
  const url = base + items[1]!.url;
  const part = await fetch(url, { headers: { range: "bytes=2-9" } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), "bytes 2-9/" + bytes.length);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes.subarray(2, 10));
  assert.equal((await fetch(url, { headers: { range: "bytes=99999999-" } })).status, 416);
  assert.equal((await fetch(url, { method: "HEAD" })).headers.get("accept-ranges"), "bytes");
  assert.deepEqual((await (await fetch(base + "/api/reels")).json()).reels, []);
  const invalid = join(dir, "bad.png");
  writeFileSync(invalid, "<html>wrong format</html>");
  await assert.rejects(client.createPost("Bad format", opts, [image, invalid]), /415/);
  await assert.rejects(client.createPost("Silent", { ...opts, as: "scout~123" }, [image]), /403/);
  assert.equal((await client.thread(root.id)).node.replies.length, 1);
});
