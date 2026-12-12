import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { activity } from "./activity.ts";
import { ask } from "./ask.ts";
import { FeedDb } from "./db.ts";
import { Memory } from "./memory.ts";

const dir = mkdtempSync(join(tmpdir(), "activity-"));
before(() => {
  process.env.FEED_STATE_DIR = dir;
  process.env.FEED_SKIP_EMBED = "1";
});
after(() => rmSync(dir, { recursive: true, force: true }));

test("nested requests survive notification reads and feed churn until answered directly", () => {
  const db = new FeedDb(":memory:");
  try {
    const root = db.createPost({ body: "Fix builds" }).post;
    const owner = db.createPost({ body: "Looking into it", as: "dispatcher", parentId: root.id }).post;
    const q = db.createPost({ body: "Which platform?", as: "coder", attention: "ask", parentId: owner.id }).post;
    db.markRead(undefined);
    for (let i = 0; i < 105; i++) db.createPost({ body: "digest", as: "scout" });
    const summary = () => activity(db).find(r => r.post.id === root.id)!.activity;
    assert.equal(summary().status, "Needs you");
    assert.equal(summary().preview?.id, q.id);
    const answer = db.createPost({ body: "Linux", parentId: q.id }).post;
    assert.equal(summary().status, "Queued");
    db.createPost({ body: "Fixed", parentId: answer.id, as: "coder", final: true });
    assert.equal(summary().count, 4);
    assert.equal(summary().status, "Completed");
  } finally { db.close(); }
});

test("a final step does not finish a running plan, and workers expose only public fields", () => {
  const db = new FeedDb(":memory:");
  try {
    const root = db.createPost({ body: "Build and review" }).post;
    const step = db.createPost({ body: "Built", parentId: root.id, as: "coder", final: true }).post;
    mkdirSync(join(dir, "plans"), { recursive: true });
    writeFileSync(join(dir, "plans", "demo.json"), JSON.stringify({
      postId: root.id, status: "running", steps: [{ index: 1, handle: "coder", status: "done" }],
    }));
    mkdirSync(join(dir, "workers", "abc123"), { recursive: true });
    writeFileSync(join(dir, "workers", "abc123", "job.json"), JSON.stringify({
      id: "abc123", parentId: step.id, lane: "review", owner: "coder", status: "done", task: "private", cwd: "/private",
    }));
    const row = activity(db)[0]!.activity;
    assert.equal(row.status, "Working");
    assert.deepEqual(row.workers, [{ id: "abc123", lane: "review", owner: "coder", status: "done" }]);
  } finally { db.close(); }
});

test("Ask recovers linked work after reopening the database without posting", async () => {
  const path = join(dir, "history.db");
  let db = new FeedDb(path);
  const root = db.createPost({ body: "Fix nightly build in oriole" }).post;
  const final = db.createPost({ body: "Removed duplicate migrations", parentId: root.id, as: "coder", final: true }).post;
  db.createPost({ body: "Split another build in atlas" });
  db.close();
  db = new FeedDb(path);
  try {
    const memory = new Memory(db.db);
    memory.upsertEntity({ id: "project:oriole", name: "oriole", type: "project", summary: "" });
    const q = "I asked for an update to this project";
    for (const params of [{ q, context: final.id }, { q, project: "project:oriole" }, { q: "where did we fix the nightly build?" }]) {
      const result = await ask(db, memory, new URLSearchParams({ context: "", project: "", ...params }));
      assert.equal(result.matches[0]?.rootId, root.id);
      assert.equal(result.matches[0]?.id, final.id);
      if (params.q === q) assert.equal(result.matches.length, 1);
    }
    assert.equal(db.feed(null, 10).length, 2);
    assert.equal(db.postById(root.id)?.replyCount, 1);
  } finally { db.close(); }
});

test("summary citations must point to the supplied records", async () => {
  const { parseSummary } = await import("./synthesis.ts");
  assert.deepEqual(parseSummary('{"answer":"Done","sources":[2,2]}', 2), { text: "Done", sources: [2] });
  for (const sources of [[], [-1], [0], [1, 3], ["1"], [1.2]]) {
    assert.equal(parseSummary(JSON.stringify({ answer: "Done", sources }), 2), undefined);
  }
});

test("a progress reply keeps the active dispatcher visible until the turn ends", () => {
  const db = new FeedDb(":memory:");
  const file = join(dir, "dispatcher-state.json");
  try {
    const root = db.createPost({ body: "Check the release" }).post;
    writeFileSync(file, JSON.stringify({ inflight: [root.id] }));
    db.createPost({ parentId: root.id, body: "Checking now", as: "dispatcher" });
    const row = activity(db)[0]!.activity;
    assert.equal(row.running, true);
    assert.equal(row.owner, "dispatcher");
    assert.equal(row.request, root.body);
    writeFileSync(file, JSON.stringify({ inflight: [] }));
    assert.equal(activity(db)[0]!.activity.running, false);
  } finally { db.close(); }
});

test("a running terminal counts once and goes idle without a new post", () => {
  const db = new FeedDb(":memory:");
  const file = join(dir, "owned-agents.json");
  try {
    const root = db.createPost({ body: "@coder check tests" }).post;
    writeFileSync(file, JSON.stringify({ agents: { coder: { workspaceId: "hc", name: "coder", parentId: root.id } } }));
    const rows = activity(db, new Map([["coder", true]]));
    assert.equal(rows.filter(r => r.activity.running).length, 1);
    assert.equal(rows[0]?.activity.owner, "coder");
    assert.equal(activity(db, new Map([["coder", false]]))[0]?.activity.running, false);
  } finally { rmSync(file, { force: true }); db.close(); }
});

test("alert preferences affect future notifications while questions stay visible", () => {
  const db = new FeedDb(":memory:");
  try {
    const root = db.createPost({ body: "test it" }).post;
    const agent = { as: "tester", parentId: root.id };
    db.setNotificationMode("important");
    assert.equal(db.createPost({ ...agent, body: "running" }).notification, null);
    assert.ok(db.createPost({ ...agent, body: "done", final: true }).notification);
    db.setNotificationMode("action");
    assert.equal(db.createPost({ ...agent, body: "finished", final: true }).notification, null);
    assert.ok(db.createPost({ ...agent, body: "which one?", attention: "ask" }).notification);
    db.setNotificationMode("off");
    assert.equal(db.createPost({ ...agent, body: "broken", attention: "failed" }).notification, null);
    assert.equal(activity(db)[0]!.activity.status, "Needs you");
    assert.equal(db.unread(), 2);
    assert.throws(() => db.setNotificationMode("invalid"));
  } finally { db.close(); }
});
