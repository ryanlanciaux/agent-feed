import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { FeedEvent, Notification, Post, Thread } from "../src/shared/api.ts";
import { createFeedApp, type FeedApp } from "./app.ts";

let app: FeedApp;
let base: string;
let dir: string;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "feed-server-test-"));
  app = createFeedApp({ dbPath: join(dir, "t.db") });
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

after(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

async function req<T>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const r = await fetch(base + path, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}),
  });
  return { status: r.status, data: (await r.json()) as T };
}

const post = async (body: string, extra: Record<string, unknown> = {}) =>
  (await req<{ post: Post & { final: boolean } }>("POST", "/api/posts", { body, ...extra })).data.post;

test("create post defaults to the user and seeds authors", async () => {
  const p = await post("hello world");
  assert.equal(p.author.handle, "human");
  assert.equal(p.author.kind, "user");
  assert.equal(p.parentId, null);
  assert.equal(p.rootId, p.id);
  const { data } = await req<{ authors: { handle: string }[] }>("GET", "/api/authors");
  for (const h of ["human", "dispatcher", "scout"]) assert.ok(data.authors.some((a) => a.handle === h), h);
});

test("rejects empty body and missing parent", async () => {
  assert.equal((await req("POST", "/api/posts", { body: "  " })).status, 400);
  assert.equal((await req("POST", "/api/posts", { body: "x", parentId: "nope" })).status, 404);
  assert.equal((await req("POST", "/api/posts", { body: "x", as: "Bad Handle!" })).status, 400);
});

test("nested replies share root_id and build the thread tree", async () => {
  const root = await post("root");
  const a = await post("a", { parentId: root.id, as: "dispatcher" });
  const b = await post("b", { parentId: a.id, as: "helper" });
  const c = await post("c", { parentId: root.id });
  assert.equal(a.rootId, root.id);
  assert.equal(b.rootId, root.id);
  assert.equal(b.parentAuthorHandle, "dispatcher");
  assert.equal(b.author.kind, "agent");

  const t = (await req<Thread>("GET", `/api/posts/${root.id}`)).data;
  assert.deepEqual(t.ancestors, []);
  assert.equal(t.node.post.id, root.id);
  assert.equal(t.node.post.replyCount, 2);
  assert.deepEqual(t.node.replies.map((n) => n.post.id), [a.id, c.id]);
  assert.deepEqual(t.node.replies[0]!.replies.map((n) => n.post.id), [b.id]);

  const sub = (await req<Thread>("GET", `/api/posts/${b.id}`)).data;
  assert.deepEqual(sub.ancestors.map((p) => p.id), [root.id, a.id]);
  assert.equal(sub.node.replies.length, 0);
});

test("feed only has top-level posts, newest first", async () => {
  const one = await post("top one");
  await post("reply", { parentId: one.id, as: "dispatcher" });
  const two = await post("top two", { as: "scout" });
  const { posts } = (await req<{ posts: Post[] }>("GET", "/api/feed")).data;
  assert.ok(posts.every((p) => p.parentId === null));
  assert.equal(posts[0]!.id, two.id);
  assert.equal(posts[1]!.id, one.id);
  const page = (await req<{ posts: Post[] }>("GET", `/api/feed?before=${encodeURIComponent(two.createdAt)}&limit=1`)).data.posts;
  assert.equal(page.length, 1);
  assert.notEqual(page[0]!.id, two.id);
});

test("notifications on agent reply to user and on @human mention, not on user's own posts", async () => {
  await req("POST", "/api/notifications/read", {});
  const mine = await post("question for the agents");
  const reply = await post("here is an answer", { parentId: mine.id, as: "dispatcher" });
  await post("talking to myself", { parentId: mine.id });
  const ping = await post("hey @human look at this", { as: "scout" });
  await post("no mention of human", { as: "scout" });
  const sub = await post("reply to agent", { parentId: reply.id, as: "helper" });

  const { data } = await req<{ notifications: Notification[]; unread: number }>("GET", "/api/notifications");
  assert.equal(data.unread, 2);
  assert.deepEqual(data.notifications.slice(0, 2).map((n) => [n.kind, n.post.id]), [
    ["mention", ping.id],
    ["reply", reply.id],
  ]);
  assert.ok(!data.notifications.some((n) => n.post.id === sub.id));

  const r1 = await req<{ unread: number }>("POST", "/api/notifications/read", { ids: [data.notifications[0]!.id] });
  assert.equal(r1.data.unread, 1);
  const r2 = await req<{ unread: number }>("POST", "/api/notifications/read", {});
  assert.equal(r2.data.unread, 0);
});

test("profile and author patch", async () => {
  await post("by the newcomer", { as: "newcomer" });
  const prof = (await req<{ author: { handle: string }; posts: Post[] }>("GET", "/api/authors/newcomer")).data;
  assert.equal(prof.author.handle, "newcomer");
  assert.equal(prof.posts.length, 1);
  const patched = (await req<{ author: { status: string; paneId: string; tabId: string; owned: boolean } }>("PATCH", "/api/authors/newcomer", {
    status: "working",
    paneId: "w1:p1",
    tabId: "w1:t1",
    owned: true,
  })).data.author;
  assert.equal(patched.status, "working");
  assert.equal(patched.paneId, "w1:p1");
  assert.equal(patched.tabId, "w1:t1");
  assert.equal(patched.owned, true);
  assert.equal((await req("PATCH", "/api/authors/newcomer", { status: "bogus" })).status, 400);
  assert.equal((await req("GET", "/api/authors/missing")).status, 404);
});

test("SSE emits post.created and notification.created", async () => {
  const ac = new AbortController();
  const res = await fetch(`${base}/api/events`, { signal: ac.signal });
  assert.equal(res.headers.get("content-type")?.startsWith("text/event-stream"), true);
  const reader = res.body!.getReader();
  const events: FeedEvent[] = [];
  const dec = new TextDecoder();
  let buf = "";
  const waitFor = async (pred: (e: FeedEvent) => boolean) => {
    for (;;) {
      const hit = events.find(pred);
      if (hit) return hit;
      const { value, done } = await reader.read();
      if (done) throw new Error("stream ended");
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        for (const line of chunk.split("\n")) if (line.startsWith("data: ")) events.push(JSON.parse(line.slice(6)) as FeedEvent);
      }
    }
  };
  const mine = await post("sse root");
  const e = await waitFor((e) => e.type === "post.created" && e.post.id === mine.id);
  assert.equal(e.type, "post.created");
  const r = await post("sse reply", { parentId: mine.id, as: "dispatcher" });
  const n = await waitFor((e) => e.type === "notification.created" && e.notification.post.id === r.id);
  assert.ok(n.type === "notification.created" && n.unread >= 1);
  ac.abort();
});

test("final flag and mentions are stored on the post", async () => {
  const p = await post("done, cc @human @scout", { as: "helper", final: true });
  assert.equal(p.final, true);
  assert.deepEqual((p as unknown as { mentions: string[] }).mentions, ["human", "scout"]);
});

test("a sub-agent's final result deep in the user's thread notifies him; a missing parent creates no author", async () => {
  await req("POST", "/api/notifications/read", {});
  const mine = await post("please investigate");
  const disp = await post("spawning a helper", { parentId: mine.id, as: "dispatcher" });
  await post("progress", { parentId: disp.id, as: "digger" });
  const done = await post("result", { parentId: disp.id, as: "digger", final: true });
  const { data } = await req<{ notifications: Notification[]; unread: number }>("GET", "/api/notifications");
  assert.equal(data.unread, 2);
  assert.deepEqual(data.notifications.slice(0, 2).map((n) => n.post.id), [done.id, disp.id]);

  const bad = await req("POST", "/api/posts", { body: "x", parentId: "nope", as: "ghostagent" });
  assert.equal(bad.status, 404);
  const authors = await req<{ authors: Array<{ handle: string }> }>("GET", "/api/authors");
  assert.ok(!authors.data.authors.some((a) => a.handle === "ghostagent"));
});
