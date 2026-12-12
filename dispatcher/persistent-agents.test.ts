import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createFeedApp, type FeedApp } from "../server/app.ts";
import type { AgentsConfig, ConfiguredAgent } from "../src/shared/agents.ts";
import { FeedClient } from "./client.ts";
import { Dispatcher } from "./core.ts";
import { extractMemoryFromExchange, rollSessionSummary } from "./memory-distill.ts";
import { RoutineRunner } from "./routines.ts";
import { HcRuntime, SessionRuntime, T3Runtime } from "./runtime.ts";

let app: FeedApp;
let client: FeedClient;
let dir: string;
let log: string;

const STUB_GUARD = `#!/bin/sh
echo "MODEL_GUARD OK"
`;

// Stub Claude that emits a session_id and logs whether --resume was passed.
const STUB_CLAUDE = `#!/usr/bin/env node
const fs = require("node:fs");
const prompt = fs.readFileSync(0, "utf8");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_LOG, "claude " + args.join(" ") + "\\n");
if (prompt.includes("Recent persistent chat history:")) {
  fs.appendFileSync(process.env.STUB_LOG, "has-chat-history\\n");
}
if (prompt.includes("Your persistent working memory")) {
  fs.appendFileSync(process.env.STUB_LOG, "has-working-memory\\n");
}
const resumeIdx = args.indexOf("--resume");
if (resumeIdx >= 0 && args[resumeIdx + 1] === "stale-id") {
  process.stderr.write("session not found");
  process.exit(1);
}
process.stdout.write(JSON.stringify({
  type: "result",
  is_error: false,
  session_id: "claude-sess-42",
  result: "Claude reply (resume=" + (resumeIdx >= 0 ? args[resumeIdx + 1] : "none") + ")",
}));
`;

// Stub Codex emitting JSONL thread_id + agent_message.
const STUB_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_LOG, "codex " + args.join(" ") + "\\n");
console.log(JSON.stringify({ type: "thread.started", thread_id: "codex-thread-99" }));
console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Codex reply ok" } }));
`;

function writeStub(name: string, body: string): string {
  const p = join(dir, name);
  writeFileSync(p, body);
  chmodSync(p, 0o755);
  return p;
}

const lines = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);

const sessionAgent = (over: Partial<ConfiguredAgent> = {}): ConfiguredAgent => ({
  handle: "advisor",
  name: "Advisor",
  avatar: "🧭",
  color: "#1d9bf0",
  kind: "claude",
  model: "sonnet",
  role: "You are @advisor, a persistent assistant.",
  cwd: join(dir, "projects/repo"),
  enabled: true,
  routable: true,
  runtime: "session",
  sessionScope: "agent",
  ...over,
});

before(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "feed-persist-disp-")));
  log = join(dir, "calls.log");
  mkdirSync(join(dir, "projects/repo"), { recursive: true });
  Object.assign(process.env, {
    STUB_LOG: log,
    FEED_GUARD_BIN: writeStub("guard", STUB_GUARD),
    FEED_CLAUDE_BIN: writeStub("claude", STUB_CLAUDE),
    FEED_CODEX_BIN: writeStub("codex", STUB_CODEX),
    FEED_STATE_DIR: join(dir, "state"),
    FEED_PROJECTS_DIR: join(dir, "projects"),
    FEED_HC_BIN: join(dir, "nonexistent-hc"),
  });
  app = createFeedApp({ dbPath: join(dir, "feed.db"), memoryJobs: false });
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
  rmSync(join(dir, "state"), { recursive: true, force: true });
});

const quiet = () => {};

test("extractMemoryFromExchange captures preferences/decisions and rolls summary", () => {
  const m = extractMemoryFromExchange({
    userText: "Always use pnpm 10 for this repo and remember that deploys go to staging first.",
    assistantText: "Got it — I'll stick to pnpm 10 and staging first.",
  });
  assert.ok(m.facts.length >= 2);
  assert.ok(m.noteLines.some((l) => /pnpm 10/i.test(l)));
  const s1 = rollSessionSummary("", m.summaryLine);
  const s2 = rollSessionSummary(s1, "User: check tests -> Reply: all green");
  assert.equal(s2.split("\n").length, 2);
});

test("dispatcher maintains persistent session with --resume and automatic memory across posts", async () => {
  await client.resetHandleSessions("dispatcher");
  const cfg: AgentsConfig = {
    maxConcurrent: 2,
    dispatcher: { kind: "claude", model: "opus", sessionScope: "agent" },
    agents: [sessionAgent()],
  };
  const d = new Dispatcher({ client, getConfig: () => cfg, log: quiet });

  const p1 = await client.createPost("Always prefer concise explainers for big changes.");
  d.enqueue(p1);
  await d.idle();

  const r1 = (await client.thread(p1.id)).node.replies[0]!.post;
  assert.equal(r1.body, "Claude reply (resume=none)");

  // Auto-distilled working memory should now exist for @dispatcher!
  const notes = await client.note("dispatcher");
  assert.match(notes.notes, /concise explainers/i);

  // Second post resumes the persisted claude-sess-42 session and injects working memory + chat history!
  const p2 = await client.createPost("What did we agree on earlier?");
  d.enqueue(p2);
  await d.idle();

  const r2 = (await client.thread(p2.id)).node.replies[0]!.post;
  assert.equal(r2.body, "Claude reply (resume=claude-sess-42)");
  assert.ok(lines().includes("has-chat-history"));
  assert.ok(lines().includes("has-working-memory"));
});

test("dispatcher can be configured to run on Codex with native thread resume", async () => {
  await client.resetHandleSessions("dispatcher");
  const cfg: AgentsConfig = {
    maxConcurrent: 2,
    dispatcher: { kind: "codex", model: "gpt-5.3-codex", sessionScope: "agent" },
    agents: [sessionAgent()],
  };
  const d = new Dispatcher({ client, getConfig: () => cfg, log: quiet });

  const p1 = await client.createPost("First codex turn");
  d.enqueue(p1);
  await d.idle();
  assert.equal((await client.thread(p1.id)).node.replies[0]!.post.body, "Codex reply ok");
  assert.ok(lines().some((l) => l.startsWith("codex exec --json")));

  const p2 = await client.createPost("Second codex turn");
  d.enqueue(p2);
  await d.idle();
  assert.ok(lines().some((l) => l.startsWith("codex exec resume codex-thread-99 --json")));
});

test("SessionRuntime routes @mentions and follow-up replies persistently across restarts", async () => {
  const sr = new SessionRuntime({ log: quiet });
  const cfg: AgentsConfig = {
    maxConcurrent: 2,
    agents: [sessionAgent()],
  };
  const d1 = new Dispatcher({
    client,
    getConfig: () => cfg,
    runtimes: { hc: new HcRuntime(), t3: new T3Runtime(), session: sr },
    log: quiet,
  });

  const p1 = await client.createPost("@advisor help me plan the auth refactor");
  d1.enqueue(p1);
  await d1.idle();
  await sr.drain();

  const t1 = await client.thread(p1.id);
  assert.equal(t1.node.replies.length, 1);
  assert.equal(t1.node.replies[0]!.post.author.handle, "advisor");
  const firstReply = t1.node.replies[0]!.post;

  // Simulate a fresh Dispatcher instance after restart and reply to @advisor without tagging!
  const sr2 = new SessionRuntime({ log: quiet });
  const d2 = new Dispatcher({
    client,
    getConfig: () => cfg,
    runtimes: { hc: new HcRuntime(), t3: new T3Runtime(), session: sr2 },
    log: quiet,
  });
  const followUp = await client.createPost("Can we keep OAuth optional?", { parentId: firstReply.id });
  d2.enqueue(followUp);
  await d2.idle();
  await sr2.drain();

  const t2 = await client.thread(followUp.id);
  assert.equal(t2.node.replies.length, 1);
  assert.equal(t2.node.replies[0]!.post.author.handle, "advisor");
  assert.equal(t2.node.replies[0]!.post.body, "Claude reply (resume=claude-sess-42)");
});

test("RoutineRunner executes manual triggers and git_push watchers on real commits", async () => {
  const repoDir = join(dir, "projects/watched-repo");
  mkdirSync(repoDir, { recursive: true });
  const git = (args: string[]) =>
    execFileSync("git", ["-C", repoDir, ...args], {
      env: { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "t@e.st", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "t@e.st" },
      stdio: "ignore",
    });
  git(["init"]);
  writeFileSync(join(repoDir, "a.txt"), "v1\n");
  git(["add", "."]);
  git(["commit", "-m", "init"]);

  const cfg: AgentsConfig = { maxConcurrent: 2, agents: [sessionAgent({ handle: "watcher", name: "Watcher" })] };
  const runner = new RoutineRunner({ client, getConfig: () => cfg, log: quiet });

  const r = await client.createRoutine({
    name: "Watch commits",
    agentHandle: "watcher",
    prompt: "Explain the latest commit.",
    scheduleKind: "git_push",
    scheduleExpr: "watched-repo",
    cwd: repoDir,
  });

  // First tick seeds HEAD without firing spuriously.
  await runner.tick();
  assert.equal((await client.routine(r.id)).runs.length, 0);

  // New commit triggers the watcher!
  writeFileSync(join(repoDir, "a.txt"), "v2\n");
  git(["add", "."]);
  git(["commit", "-m", "second"]);
  await runner.tick();

  const afterWatch = await client.routine(r.id);
  assert.equal(afterWatch.runs.length, 1);
  assert.equal(afterWatch.routine.lastStatus, "ok");
  assert.ok(afterWatch.routine.lastPostId);

  // Manual trigger also executes cleanly.
  await runner.runById(r.id);
  assert.equal((await client.routine(r.id)).runs.length, 2);
});
