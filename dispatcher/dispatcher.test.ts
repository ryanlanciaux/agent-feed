import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createFeedApp, type FeedApp } from "../server/app.ts";
import { FeedClient, type FeedPost } from "./client.ts";
import { Dispatcher, decideRoute } from "./core.ts";
import { describeHerdrCliError, loadOwned, saveOwned, spawnAgent, validateSpawn, type OwnedAgent } from "./herdr.ts";

let app: FeedApp;
let client: FeedClient;
let dir: string;
let log: string;

const STUB_GUARD = `#!/bin/sh
echo "guard $*" >> "$STUB_LOG"
if [ -f "$STUB_DIR/refuse" ]; then echo "MODEL_GUARD REFUSED: stub" >&2; exit 64; fi
echo "MODEL_GUARD OK"
`;

const STUB_CLAUDE = `#!/usr/bin/env node
const fs = require("node:fs");
const prompt = fs.readFileSync(0, "utf8");
fs.appendFileSync(process.env.STUB_LOG, "claude " + process.argv.slice(2).join(" ") + "\\n");
fs.appendFileSync(process.env.STUB_LOG, "claude-env FEED_AS=" + process.env.FEED_AS + " KEY=" + (process.env.ANTHROPIC_API_KEY ?? "unset") + " BASE=" + (process.env.ANTHROPIC_BASE_URL ?? "unset") + "\\n");
const id = (prompt.match(/HUMAN just posted \\[([^\\]]+)\\]/) || [])[1];
const done = () => process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: "stub fallback answer" }));
if (fs.existsSync(process.env.STUB_DIR + "/claude-posts") && id) {
  fetch(process.env.FEED_URL + "/api/posts", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ body: "stub reply via feed", parentId: id, as: process.env.FEED_AS }) }).then(done);
} else done();
`;

const STUB_HERDR = `#!/usr/bin/env node
const fs = require("node:fs");
const a = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_LOG, "herdr " + a.join(" ").replace(/\\n/g, "\\\\n") + "\\n");
const out = (o) => process.stdout.write(JSON.stringify({ id: "x", result: o }));
const live = fs.existsSync(process.env.STUB_DIR + "/live") ? fs.readFileSync(process.env.STUB_DIR + "/live", "utf8").split("\\n") : [];
const k = a[0] + " " + a[1];
if (k === "workspace list") out({ workspaces: [{ workspace_id: "w9", label: "other" }, { workspace_id: "w1", label: "agent-feed" }] });
else if (k === "tab create") out({ tab: { tab_id: "w1:t7" }, root_pane: { pane_id: "w1:p7" } });
else if (k === "agent get") { if (live.includes(a[2])) out({ agent: { name: a[2], agent_status: "idle" } }); else { process.stderr.write(JSON.stringify({ error: { code: "agent_not_found", message: "agent target " + a[2] + " not found" } })); process.exit(1); } }
else out({});
`;

function writeStub(name: string, body: string): string {
  const p = join(dir, name);
  writeFileSync(p, body);
  chmodSync(p, 0o755);
  return p;
}

const lines = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "feed-dispatch-test-"));
  log = join(dir, "calls.log");
  mkdirSync(join(dir, "projects/repo"), { recursive: true });
  mkdirSync(join(dir, "outside"), { recursive: true });
  Object.assign(process.env, {
    STUB_LOG: log,
    STUB_DIR: dir,
    FEED_GUARD_BIN: writeStub("guard", STUB_GUARD),
    FEED_CLAUDE_BIN: writeStub("claude", STUB_CLAUDE),
    FEED_HERDR_BIN: writeStub("herdr", STUB_HERDR),
    FEED_STATE_DIR: join(dir, "state"),
    FEED_PROJECTS_DIR: join(dir, "projects"),
    ANTHROPIC_API_KEY: "sk-should-be-scrubbed",
    ANTHROPIC_BASE_URL: "http://should-be-scrubbed",
  });
  app = createFeedApp({ dbPath: join(dir, "t.db") });
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
  client = new FeedClient(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}`);
  process.env.FEED_URL = client.base;
});

after(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  rmSync(log, { force: true });
  for (const f of ["refuse", "claude-posts", "live"]) rmSync(join(dir, f), { force: true });
  rmSync(join(dir, "state"), { recursive: true, force: true });
});

const quiet = () => {};
const dispatcherReplies = async (id: string) =>
  (await client.thread(id)).node.replies.filter((n) => n.post.author.handle === "dispatcher").map((n) => n.post.body);

const owned = (name: string, parentId: string): OwnedAgent => ({
  name,
  herdrName: `af-${name}`,
  paneId: "w1:p3",
  tabId: "w1:t3",
  workspaceId: "w1",
  parentId,
  model: "sonnet",
  cwd: join(dir, "projects"),
  createdAt: new Date().toISOString(),
  lastActive: new Date().toISOString(),
});

test("decideRoute: forward only to a live owned sub-agent", async () => {
  const root = await client.createPost("root");
  const byHelper = await client.createPost("helper says", { as: "helper", parentId: root.id });
  const byScout = await client.createPost("scout says", { as: "scout" });
  const reg = { helper: owned("helper", root.id) };
  assert.equal(decideRoute(byHelper, reg, true).kind, "forward");
  assert.equal(decideRoute(byHelper, reg, false).kind, "dispatch");
  assert.equal(decideRoute(byScout, reg, true).kind, "dispatch");
  assert.equal(decideRoute(root, reg, true).kind, "dispatch");
  assert.equal(decideRoute(null, reg, true).kind, "dispatch");
});

test("guard refusal: claude is never launched and nothing is posted", async () => {
  writeFileSync(join(dir, "refuse"), "");
  const p = await client.createPost("please help");
  const d = new Dispatcher({ client, log: quiet });
  d.enqueue(p);
  await d.idle();
  assert.ok(lines().some((l) => l.startsWith("guard launch claude env -u ANTHROPIC_API_KEY")));
  assert.ok(!lines().some((l) => l.startsWith("claude ")), "claude must not run");
  assert.deepEqual(await dispatcherReplies(p.id), []);
  assert.equal((await client.profile("dispatcher"))!.author.status, "idle");
});

test("dispatch: opus run with scrubbed env, result posted as fallback reply", async () => {
  const p = await client.createPost("what's up?");
  const d = new Dispatcher({ client, log: quiet });
  d.enqueue(p);
  await d.idle();
  const guardLine = lines().find((l) => l.startsWith("guard "))!;
  assert.match(guardLine, /launch claude env( -u \w+){5} claude --model opus -p --effort medium/);
  const claudeLine = lines().find((l) => l.startsWith("claude --"))!;
  assert.match(claudeLine, /^claude --model opus -p --effort medium --output-format json --allowedTools Bash\(.*\/bin\/feed:\*\) Read Grep Glob$/);
  assert.ok(lines().includes("claude-env FEED_AS=dispatcher KEY=unset BASE=unset"));
  assert.deepEqual(await dispatcherReplies(p.id), ["stub fallback answer"]);
  const n = (await client.notifications()).notifications[0]!;
  assert.equal(n.kind, "reply");
  assert.equal(n.post.parentId, p.id);
});

test("dispatch: no duplicate when the agent already replied via feed", async () => {
  writeFileSync(join(dir, "claude-posts"), "");
  const p = await client.createPost("reply yourself");
  const d = new Dispatcher({ client, log: quiet });
  d.enqueue(p);
  await d.idle();
  assert.deepEqual(await dispatcherReplies(p.id), ["stub reply via feed"]);
});

test("handled marker persists across restarts; catch-up handles missed posts once", async () => {
  const d1 = new Dispatcher({ client, dry: true, log: quiet });
  const a = await client.createPost("first");
  d1.enqueue(a);
  await d1.idle();
  const missed = await client.createPost("posted while down");
  const d2 = new Dispatcher({ client, dry: true, log: quiet });
  d2.enqueue(a);
  await d2.catchUp();
  await d2.idle();
  assert.equal((await dispatcherReplies(a.id)).length, 1);
  assert.equal((await dispatcherReplies(missed.id)).length, 1);
  await d2.catchUp();
  await d2.idle();
  assert.equal((await dispatcherReplies(missed.id)).length, 1);
});

test("dry mode: canned reply, no claude, no herdr, notification created", async () => {
  const p = await client.createPost("dry please");
  const d = new Dispatcher({ client, dry: true, log: quiet });
  d.enqueue(p);
  await d.idle();
  const r = await dispatcherReplies(p.id);
  assert.equal(r.length, 1);
  assert.match(r[0]!, /^dry-run: dispatcher received "dry please"/);
  assert.deepEqual(lines(), []);
});

test("forward: the user's reply to a live sub-agent goes to its herdr agent", async () => {
  const root = await client.createPost("big task");
  const sub = await client.createPost("progress", { as: "worker", parentId: root.id });
  saveOwned({ worker: owned("worker", root.id) });
  writeFileSync(join(dir, "live"), "af-worker\n");
  const mine = await client.createPost("try the other approach", { parentId: sub.id });
  const d = new Dispatcher({ client, log: quiet });
  d.enqueue(mine);
  await d.idle();
  const prompt = lines().find((l) => l.startsWith("herdr agent prompt af-worker "));
  assert.ok(prompt, lines().join("\n"));
  assert.match(prompt, new RegExp(`reply ${mine.id}`));
  assert.ok(!lines().some((l) => l.startsWith("claude ")));
  assert.deepEqual(await dispatcherReplies(mine.id), []);
});

test("forward falls back to the dispatcher when the sub-agent is gone", async () => {
  const root = await client.createPost("task");
  const sub = await client.createPost("progress", { as: "ghost", parentId: root.id });
  saveOwned({ ghost: owned("ghost", root.id) });
  const mine = await client.createPost("hello?", { parentId: sub.id });
  const d = new Dispatcher({ client, log: quiet });
  d.enqueue(mine);
  await d.idle();
  assert.ok(lines().some((l) => l.startsWith("claude --model opus")));
  assert.equal((await dispatcherReplies(mine.id)).length, 1);
});

test("final post from an owned sub-agent closes only its recorded tab", async () => {
  const root = await client.createPost("task");
  saveOwned({ finisher: owned("finisher", root.id) });
  await client.patchAuthor("finisher", { status: "working", tabId: "w1:t3", owned: true });
  const d = new Dispatcher({ client, log: quiet });
  const fin = await client.createPost("all done", { as: "finisher", parentId: root.id, final: true });
  d.onEvent({ type: "post.created", post: fin });
  for (let i = 0; i < 100 && loadOwned().finisher; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(loadOwned().finisher, undefined);
  assert.ok(lines().includes("herdr tab close w1:t3"));
  assert.equal((await client.profile("finisher"))!.author.status, "done");

  const stranger = await client.createPost("final from an unowned agent", { as: "stranger", final: true });
  d.onEvent({ type: "post.created", post: stranger as FeedPost });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(lines().filter((l) => l.startsWith("herdr tab close")).length, 1);
});

test("idle sweep closes gone or stale owned agents only", async () => {
  const root = await client.createPost("task");
  const stale = { ...owned("stale", root.id), tabId: "w1:t8", lastActive: new Date(Date.now() - 60 * 60_000).toISOString() };
  const fresh = { ...owned("fresh", root.id), tabId: "w1:t9" };
  saveOwned({ stale, fresh });
  writeFileSync(join(dir, "live"), "af-stale\naf-fresh\n");
  await new Dispatcher({ client, log: quiet }).sweep();
  assert.deepEqual(Object.keys(loadOwned()), ["fresh"]);
  assert.ok(lines().includes("herdr tab close w1:t8"));
  assert.ok(!lines().includes("herdr tab close w1:t9"));
});

test("validateSpawn refuses bad names, models and cwd outside projects", () => {
  const base = { name: "fixer", parentId: "abc", task: "do it" };
  assert.equal(validateSpawn(base).model, "sonnet");
  assert.equal(validateSpawn({ ...base, model: "opus" }).model, "opus");
  assert.throws(() => validateSpawn({ ...base, model: "haiku" }), /REFUSED/);
  assert.throws(() => validateSpawn({ ...base, model: "opus-fast" }), /REFUSED/);
  assert.throws(() => validateSpawn({ ...base, name: "Bad Name" }), /name must match/);
  assert.throws(() => validateSpawn({ ...base, name: "dispatcher" }), /reserved/);
  assert.throws(() => validateSpawn({ ...base, cwd: join(dir, "outside") }), /REFUSED: cwd/);
  assert.equal(validateSpawn({ ...base, cwd: join(dir, "projects/repo") }).cwd, join(dir, "projects/repo"));
});

test("spawn: guard refusal stops before any tab is created", async () => {
  writeFileSync(join(dir, "refuse"), "");
  const root = await client.createPost("task");
  await assert.rejects(spawnAgent({ name: "nope", parentId: root.id, task: "x" }, client), /MODEL_GUARD REFUSED/);
  assert.ok(!lines().some((l) => l.startsWith("herdr tab create")));
  assert.deepEqual(loadOwned(), {});
});

test("spawn: tab in agent-feed workspace, keys unset, agent started and prompted, author registered", async () => {
  const root = await client.createPost("task");
  const rec = await spawnAgent({ name: "builder", parentId: root.id, task: "build the thing", cwd: join(dir, "projects/repo") }, client);
  assert.equal(rec.tabId, "w1:t7");
  const l = lines();
  assert.match(l.find((x) => x.startsWith("guard"))!, /claude --model sonnet --effort medium --dangerously-skip-permissions$/);
  assert.ok(l.includes(`herdr tab create --workspace w1 --cwd ${join(dir, "projects/repo")} --label af-builder --no-focus`));
  assert.match(l.find((x) => x.startsWith("herdr pane run"))!, /^herdr pane run w1:p7 unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN OPENAI_API_KEY XAI_API_KEY OPENROUTER_API_KEY ANTHROPIC_BASE_URL; export FEED_AS='builder'/);
  assert.ok(l.includes("herdr agent start af-builder --kind claude --pane w1:p7 --timeout 60000 -- --model sonnet --effort medium --dangerously-skip-permissions"));
  const prompt = l.find((x) => x.startsWith("herdr agent prompt af-builder"))!;
  assert.match(prompt, new RegExp(`reply ${root.id} --final`));
  assert.deepEqual(Object.keys(loadOwned()), ["builder"]);
  const a = (await client.profile("builder"))!.author;
  assert.equal(a.status, "working");
  assert.equal(a.owned, true);
  assert.equal(a.tabId, "w1:t7");
  await assert.rejects(spawnAgent({ name: "builder", parentId: root.id, task: "again" }, client), /still live/);
});

test("spawn: refuses past FEED_MAX_AGENTS live sub-agents", async () => {
  const root = await client.createPost("task");
  saveOwned({ a: owned("a", root.id), b: owned("b", root.id) });
  await assert.rejects(spawnAgent({ name: "third", parentId: root.id, task: "x" }, client), /limit 2/);
  assert.ok(!lines().some((l) => l.startsWith("herdr tab create")));
});

test("idle sweep keeps an agent when herdr errors instead of reporting not found", async () => {
  const root = await client.createPost("task");
  const flaky = { ...owned("flaky", root.id), tabId: "w1:t5", lastActive: new Date(Date.now() - 60 * 60_000).toISOString() };
  saveOwned({ flaky });
  const prev = process.env.FEED_HERDR_BIN;
  process.env.FEED_HERDR_BIN = writeStub("herdr-broken", "#!/bin/sh\necho busy >&2\nexit 1\n");
  try {
    await new Dispatcher({ client, log: quiet }).sweep();
  } finally {
    process.env.FEED_HERDR_BIN = prev;
  }
  assert.deepEqual(Object.keys(loadOwned()), ["flaky"]);
});

test("describeHerdrCliError points at a stopped herdr server", () => {
  const msg = describeHerdrCliError(
    ["workspace", "list"],
    { code: 1, stdout: "", stderr: "server_not_running at ~/.config/herdr/herdr.sock" },
    "server_not_running",
  );
  assert.match(msg, /herdr server is not running/);
  assert.match(msg, /herdr workspace create --label /);
  const other = describeHerdrCliError(["tab", "create"], { code: 1, stdout: "", stderr: "boom" }, "busy");
  assert.match(other, /herdr tab create failed: boom/);
  assert.doesNotMatch(other, /herdr server is not running/);
});
