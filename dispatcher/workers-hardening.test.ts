import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { parseAgentsConfig, type AgentsConfig } from "../src/shared/agents.ts";
import { workCommand } from "../bin/feed.ts";
import { FeedClient, workerHeaders } from "./client.ts";
import { guardCli, officialBinIssue } from "./herdr.ts";
import { runSessionTurn } from "./session-driver.ts";
import {
  cleanJobs,
  confineOf,
  listJobs,
  loadJob,
  pruneExpired,
  runWorkerJob,
  startWorker,
  stopJob,
  workerIdentity,
  type StartWorkerInput,
} from "./workers.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "feed-workers-hard-")));
const projects = join(base, "projects");
const state = join(base, "state");
const bin = join(base, "bin");
const repo = join(projects, "app");
const ENV = [
  "FEED_STATE_DIR", "FEED_PROJECTS_DIR", "FEED_WORKER", "FEED_AS", "FEED_CLAUDE_BIN", "FEED_GUARD_BIN", "FEED_AGY_BIN", "FEED_CODEX_BIN", "HOME", "FEED_UNATTENDED",
  "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL",
];
const saved: Record<string, string | undefined> = {};
const sleepers: Array<ReturnType<typeof spawn>> = [];

const sh = (cwd: string, ...args: string[]): string => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const stub = (name: string, body: string): string => {
  mkdirSync(bin, { recursive: true });
  const p = join(bin, name);
  writeFileSync(p, body);
  chmodSync(p, 0o755);
  return p;
};

before(() => {
  for (const k of ENV) saved[k] = process.env[k];
  process.env.FEED_STATE_DIR = state;
  process.env.FEED_PROJECTS_DIR = projects;
  delete process.env.FEED_WORKER;
  delete process.env.FEED_AS;
  Object.assign(process.env, { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" });
  mkdirSync(repo, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  writeFileSync(join(repo, "a.txt"), "one\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-q", "-m", "init");
});

after(() => {
  for (const c of sleepers) c.kill("SIGKILL");
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(base, { recursive: true, force: true });
});

const agent = (handle: string, over: Record<string, unknown> = {}) => ({
  handle,
  name: handle,
  avatar: handle[0]!.toUpperCase(),
  color: "#1d9bf0",
  kind: "claude",
  model: "sonnet",
  role: `Role of ${handle}.`,
  enabled: true,
  routable: true,
  ...over,
});
const config = (maxWorkers = 2): AgentsConfig =>
  parseAgentsConfig({
    maxConcurrent: 3,
    agents: [
      agent("coder", { orchestration: { maxWorkers, lanes: { simple: { model: "sonnet" }, review: { agent: "reviewer" }, peek: { agent: "scout2" }, look: { agent: "neon" } } } }),
      agent("lead", { orchestration: { lanes: { simple: { model: "sonnet" } } } }),
      agent("reviewer", { model: "claude-opus-5-5", role: "Review code." }),
      agent("scout2", { kind: "grok", model: "grok-4.6" }),
      agent("neon", { kind: "agy", model: "" }),
    ],
  });

const fakeRunner = (): number => {
  const child = spawn("sleep", ["600"], { detached: true, stdio: "ignore" });
  child.unref();
  sleepers.push(child);
  return child.pid!;
};
const input = (over: Partial<StartWorkerInput> = {}): StartWorkerInput => ({
  config: config(),
  owner: "coder",
  lane: "simple",
  task: "add a thing",
  cwd: repo,
  feedUrl: "http://127.0.0.1:5361",
  ...over,
});
const cleanAll = () => {
  for (const j of listJobs()) if (j.status === "running") stopJob(j.owner, j.id);
  for (const o of ["coder", "lead"]) cleanJobs(o, { all: true, force: true });
};

async function capture(fn: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.join(" "));
  try {
    await fn();
  } finally {
    console.log = orig;
  }
  return lines.join("\n");
}

const client = new FeedClient("http://127.0.0.1:1");
const work = (as: string, ...argv: string[]) => {
  const flags = new Map<string, string | true>();
  const pos: string[] = [];
  for (const a of argv) {
    if (a === "--all" || a === "--force") flags.set(a, true);
    else pos.push(a);
  }
  return capture(() => workCommand(pos, flags, as, client, config()));
};

test("workCommand: only an orchestrator may use it, and collect/stop/clean are limited to the caller's own workers", async () => {
  await assert.rejects(work("reviewer", "ls"), /@reviewer is not an orchestrator/);
  const mine = startWorker(input(), { launch: fakeRunner }).job;
  try {
    await assert.rejects(work("lead", "collect", mine.id), /no worker .* for @lead/);
    await assert.rejects(work("lead", "stop", mine.id), /no worker .* for @lead/);
    assert.equal(loadJob(mine.id)?.status, "running", "another owner cannot stop it");
    assert.match(await work("lead", "clean", mine.id), /skipped .*no such worker/);
    assert.match(await work("lead", "ls"), /\(no workers\)/);
    assert.ok(loadJob(mine.id), "another owner cannot clean it");

    assert.match(await work("coder", "ls"), new RegExp(`${mine.id}\\trunning`));
    assert.match(await work("coder", "collect", mine.id), /still running/);
    assert.match(await work("coder", "stop", mine.id), /stopped/);
    assert.match(await work("coder", "collect", mine.id), /== .* stopped: stopped by owner/);
    assert.equal(loadJob(mine.id)?.collected, true);
    assert.match(await work("coder", "clean"), new RegExp(`removed ${mine.id}`));
    assert.equal(loadJob(mine.id), null);
  } finally {
    cleanAll();
  }
});

test("server-side guard: a worker identity or header is refused on writes, reads stay open", async () => {
  const { createFeedApp } = await import("../server/app.ts");
  const dir = mkdtempSync(join(tmpdir(), "feed-guard-"));
  writeFileSync(join(dir, "agents.json"), readFileSync(resolve(import.meta.dirname, "../agents.example.json")));
  const app = createFeedApp({ dbPath: join(dir, "t.db"), agentsPath: join(dir, "agents.json") });
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(url + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  try {
    const root = (await (await call("POST", "/api/posts", { body: "root" })).json()) as { post: { id: string } };
    // identity: FEED_AS=coder~abc123 is what a worker's env carries
    assert.equal((await call("POST", "/api/posts", { body: "x", parentId: root.post.id, as: "coder~abc123" })).status, 403);
    // header, even when the body claims to be the owner (what `env -u FEED_WORKER` plus the client still sends)
    assert.equal((await call("POST", "/api/posts", { body: "x", parentId: root.post.id, as: "coder" }, { "x-feed-worker": "coder~abc123" })).status, 403);
    assert.equal((await call("POST", "/api/explainers", { as: "coder~abc123", title: "t", summary: "s", parentId: root.post.id })).status, 403);
    assert.equal((await call("PATCH", "/api/memory/notes/coder", { append: "x" }, { "x-feed-worker": "1" })).status, 403);
    assert.equal((await call("PUT", "/api/memory/notes/coder~abc123", { notes: "x" })).status, 403);
    assert.equal((await call("POST", `/api/reels?parent=${root.post.id}&caption=c&as=coder~abc123`)).status, 403);
    // the owner still posts, and a worker can read
    assert.equal((await call("POST", "/api/posts", { body: "rollup", parentId: root.post.id, as: "coder" })).status, 201);
    for (const path of ["/api/feed", `/api/posts/${root.post.id}`, "/api/authors", "/api/recall?q=root"]) {
      assert.equal((await call("GET", path, undefined, { "x-feed-worker": "coder~abc123" })).status, 200, path);
    }
    const thread = (await (await call("GET", `/api/posts/${root.post.id}`)).json()) as { node: { replies: unknown[] } };
    assert.equal(thread.node.replies.length, 1, "refused writes created nothing");
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workerHeaders: the client announces a worker even when FEED_WORKER was unset", () => {
  assert.deepEqual(workerHeaders({ FEED_WORKER: "1", FEED_AS: "coder~abc123" }), { "x-feed-worker": "coder~abc123" });
  assert.deepEqual(workerHeaders({ FEED_AS: "coder~abc123" }), { "x-feed-worker": "coder~abc123" });
  assert.deepEqual(workerHeaders({ FEED_AS: "coder" }), {});
  assert.deepEqual(workerHeaders({}), {});
});

// Stub claude records argv, cwd and the env the worker was launched with, then answers like `claude -p --output-format json`.
const STUB_CLAUDE = `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), env: { FEED_WORKER: process.env.FEED_WORKER, FEED_WORKER_ID: process.env.FEED_WORKER_ID, FEED_WORKER_OWNER: process.env.FEED_WORKER_OWNER, FEED_AS: process.env.FEED_AS, FEED_URL: process.env.FEED_URL, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ?? null } }) + "\\n");
process.stdin.resume(); process.stdin.on("end", () => { console.log(JSON.stringify({ result: "report", session_id: "s1" })); });
`;

test("runWorkerJob: the worker env reaches the child, and in-place lanes are read-only with no skip-permissions", async () => {
  const log = join(base, "claude.log");
  writeFileSync(log, "");
  process.env.STUB_LOG = log;
  process.env.FEED_CLAUDE_BIN = stub("claude", STUB_CLAUDE);
  process.env.FEED_GUARD_BIN = stub("guard", "#!/bin/sh\nexit 0\n");
  process.env.ANTHROPIC_API_KEY = "sk-should-be-scrubbed";
  const lines = () =>
    readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { argv: string[]; cwd: string; env: Record<string, string | null> });
  try {
    // review lane runs where the owner points it: read-only
    const review = startWorker(input({ lane: "review" }), { launch: fakeRunner }).job;
    assert.equal(review.confine, "read-only");
    assert.equal(review.tree, null);
    const r1 = await runWorkerJob(review.id);
    assert.equal(r1.status, "done");
    const seen = lines()[0]!;
    assert.deepEqual(seen.env, {
      FEED_WORKER: "1",
      FEED_WORKER_ID: review.id,
      FEED_WORKER_OWNER: "coder",
      FEED_AS: `coder~${review.id}`,
      FEED_URL: "http://127.0.0.1:5361",
      ANTHROPIC_API_KEY: null,
    });
    assert.equal(realpathSync(seen.cwd), repo);
    assert.ok(seen.argv.includes("--allowedTools"), "restricted tool set");
    assert.ok(!seen.argv.includes("--dangerously-skip-permissions"), "no skip-permissions in the owner's tree");
    const tools = seen.argv.slice(seen.argv.indexOf("--allowedTools") + 1, seen.argv.indexOf("--allowedTools") + 20);
    assert.ok(tools.includes("Read") && tools.includes("Grep"));
    assert.ok(seen.argv.includes("--disallowedTools") && seen.argv.some((a) => a.startsWith("Bash(git diff*--o")), "git diff --output is denied");
    assert.ok(!tools.includes("Edit") && !tools.includes("Write") && !tools.some((t) => t.startsWith("Bash(rm") || t === "Bash"), "read-only set has no write tools");

    // an edit lane with isolation off is confined to a workspace tool set
    const inPlace = startWorker(input({ isolate: false }), { launch: fakeRunner }).job;
    assert.equal(inPlace.confine, "workspace");
    await runWorkerJob(inPlace.id);
    const ws = lines()[1]!;
    assert.ok(ws.argv.includes("Edit") && ws.argv.includes("Write"));
    assert.ok(!ws.argv.includes("--dangerously-skip-permissions"));

    // an isolated worktree is private to the worker, so it keeps the unattended mode
    const isolated = startWorker(input(), { launch: fakeRunner }).job;
    assert.equal(isolated.confine, null);
    await runWorkerJob(isolated.id);
    const priv = lines()[2]!;
    assert.ok(priv.argv.includes("--dangerously-skip-permissions"));
    assert.equal(realpathSync(priv.cwd), realpathSync(isolated.tree!));
    assert.equal(priv.env.FEED_AS, `coder~${isolated.id}`);

    // old job files without `confine` read as read-only when there is no private tree
    assert.equal(confineOf({ ...review, confine: undefined }), "read-only");
    assert.equal(confineOf({ ...isolated, confine: undefined }), null);
    assert.equal(workerIdentity(isolated), `coder~${isolated.id}`);
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.FEED_CLAUDE_BIN;
    delete process.env.FEED_GUARD_BIN;
    cleanAll();
  }
});

test("in-place lanes refuse kinds that cannot be confined (grok, agy) before anything is created", () => {
  assert.throws(() => startWorker(input({ lane: "peek" }), { launch: fakeRunner }), /grok cannot be confined to read-only/);
  assert.throws(() => startWorker(input({ lane: "look" }), { launch: fakeRunner }), /agy cannot be confined to read-only/);
  assert.deepEqual(listJobs(), []);
});

test("model guard covers every kind, official binaries only, and refuses unknown kinds", async () => {
  const home = join(base, "home");
  mkdirSync(home, { recursive: true });
  process.env.HOME = home; // no ~/.local/bin/herdr-model-guard here, so the built-in guard answers
  delete process.env.FEED_GUARD_BIN;
  try {
    const refused = (r: { code: number; stderr: string }, re: RegExp) => {
      assert.notEqual(r.code, 0);
      assert.match(r.stderr, re);
    };
    refused(await guardCli("zed", "", "zed"), /no model guard/);
    assert.equal((await guardCli("codex", "gpt-6.3-astra", "codex")).code, 0);
    refused(await guardCli("codex", "gpt-9", "/x/codex"), /not in allowlist/);
    assert.equal((await guardCli("codex", "gpt-5.3-codex", "/opt/homebrew/bin/codex")).code, 0);
    assert.equal((await guardCli("codex", "", "codex")).code, 0);
    refused(await guardCli("agy", "gpt-4o", "/x/agy"), /not allowed/);
    assert.equal((await guardCli("agy", "gemini-4-neon-high", "/x/agy")).code, 0);
    assert.equal((await guardCli("agy", "", "/x/agy")).code, 0);
    refused(await guardCli("agy", "", "/x/agy-wrapper"), /official 'agy' binary/);
    refused(await guardCli("grok", "grok-9", "/x/grok"), /not in allowlist/);
    assert.equal(officialBinIssue("codex", "/usr/local/bin/codex"), null);
    assert.match(officialBinIssue("codex", "/tmp/run-codex.sh") ?? "", /no wrappers/);

    // through the session driver: a wrapper is refused and never executed
    const marker = join(base, "wrapper-ran");
    process.env.FEED_AGY_BIN = stub("agy-wrapper", `#!/bin/sh\ntouch ${marker}\necho '{"response":"x","status":"SUCCESS"}'\n`);
    const turn = await runSessionTurn({ kind: "agy", model: "", prompt: "hi", feedAs: "coder", feedUrl: "http://x" });
    assert.equal(turn.refused, true);
    assert.match(turn.error, /official 'agy' binary/);
    assert.equal(existsSync(marker), false);

    process.env.FEED_CODEX_BIN = stub("codex", "#!/bin/sh\ntouch " + marker + "\n");
    const bad = await runSessionTurn({ kind: "codex", model: "gpt-9", prompt: "hi", feedAs: "coder", feedUrl: "http://x" });
    assert.equal(bad.refused, true);
    assert.equal(existsSync(marker), false, "a refused model never launches");

    const unknown = await runSessionTurn({ kind: "mystery" as never, model: "", prompt: "hi", feedAs: "coder", feedUrl: "http://x" });
    assert.equal(unknown.refused, true);
    assert.match(unknown.error, /no model guard/);

    const grok = await runSessionTurn({ kind: "grok", model: "grok-4.6", prompt: "hi", feedAs: "coder", feedUrl: "http://x", confine: "read-only" });
    assert.equal(grok.refused, true);
    assert.match(grok.error, /cannot be confined/);
  } finally {
    delete process.env.FEED_AGY_BIN;
    delete process.env.FEED_CODEX_BIN;
  }
});

test("codex in a confined tree runs with a sandbox, never the bypass flag", async () => {
  const log = join(base, "codex.log");
  process.env.FEED_GUARD_BIN = stub("guard", "#!/bin/sh\nexit 0\n");
  process.env.FEED_CODEX_BIN = stub("codex", `#!/bin/sh\necho "$@" >> ${log}\ncat >/dev/null\necho '{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}'\n`);
  try {
    const ro = await runSessionTurn({ kind: "codex", model: "gpt-5.3-codex", prompt: "hi", feedAs: "coder~a1", feedUrl: "http://x", confine: "read-only" });
    assert.equal(ro.ok, true);
    const free = await runSessionTurn({ kind: "codex", model: "gpt-5.3-codex", prompt: "hi", feedAs: "coder~a1", feedUrl: "http://x" });
    assert.equal(free.ok, true);
    const [first, second] = readFileSync(log, "utf8").trim().split("\n");
    assert.match(first!, /-s read-only/);
    assert.doesNotMatch(first!, /dangerously-bypass/);
    assert.match(second!, /dangerously-bypass/);
  } finally {
    delete process.env.FEED_GUARD_BIN;
    delete process.env.FEED_CODEX_BIN;
  }
});

test("cap race: parallel `work start` processes never exceed maxWorkers", async () => {
  const sleeperPid = fakeRunner();
  const script = join(base, "start-one.ts");
  writeFileSync(
    script,
    `import { startWorker } from ${JSON.stringify(resolve(import.meta.dirname, "workers.ts"))};
const input = JSON.parse(process.env.START_INPUT!);
try {
  startWorker(input, { launch: () => Number(process.env.SLEEPER_PID) });
  console.log("started");
} catch (e) {
  console.log("refused: " + (e instanceof Error ? e.message : String(e)));
}
`,
  );
  const attempts = 6;
  const run = () =>
    new Promise<string>((done) => {
      const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", script], {
        env: { ...process.env, START_INPUT: JSON.stringify(input({ config: config(2) })), SLEEPER_PID: String(sleeperPid) },
        stdio: ["ignore", "pipe", "inherit"],
      });
      let out = "";
      child.stdout.on("data", (d: Buffer) => (out += d.toString()));
      child.on("close", () => done(out.trim()));
    });
  try {
    const results = await Promise.all(Array.from({ length: attempts }, run));
    assert.equal(results.filter((r) => r === "started").length, 2, results.join(" | "));
    assert.equal(results.filter((r) => /maxWorkers 2/.test(r)).length, attempts - 2, results.join(" | "));
    assert.equal(listJobs("coder").filter((j) => j.status === "running").length, 2);
    assert.ok(!existsSync(join(state, "workers", ".start-lock")), "lock released");
  } finally {
    cleanAll();
  }
});

test("a job still being launched (pid null) is not marked failed by ls/wait", () => {
  let seenDuringLaunch: string | undefined;
  let pidDuringLaunch: number | null | undefined;
  const { job } = startWorker(input(), {
    launch: () => {
      const [mid] = listJobs("coder");
      seenDuringLaunch = mid?.status;
      pidDuringLaunch = mid?.pid;
      return fakeRunner();
    },
  });
  try {
    assert.equal(pidDuringLaunch, null);
    assert.equal(seenDuringLaunch, "running");
    assert.equal(loadJob(job.id)?.status, "running");
    assert.ok(loadJob(job.id)?.pid);
  } finally {
    cleanAll();
  }
});

test("stopped workers: leftovers are snapshotted so clean and pruneExpired remove the worktree without --force", () => {
  for (const via of ["clean", "prune"] as const) {
    const { job } = startWorker(input(), { launch: fakeRunner });
    writeFileSync(join(job.tree!, "wip.txt"), "half done\n");
    const stopped = stopJob("coder", job.id);
    assert.equal(stopped.status, "stopped");
    assert.match(sh(repo, "log", "--oneline", `${job.base}..${job.branch}`), /snapshot of uncommitted changes/);
    assert.equal(sh(job.tree!, "status", "--porcelain"), "");
    if (via === "clean") {
      const r = cleanJobs("coder", { all: true });
      assert.deepEqual(r.removed, [job.id]);
      assert.deepEqual(r.skipped, []);
      assert.deepEqual(r.keptBranches, [job.branch]);
    } else {
      const finished = Date.parse(loadJob(job.id)!.finishedAt!);
      assert.equal(pruneExpired("coder", 3_600_000, finished + 2 * 3_600_000), 1);
    }
    assert.ok(!existsSync(job.tree!), "worktree removed");
    assert.equal(loadJob(job.id), null);
    assert.match(sh(repo, "show", `${job.branch}:wip.txt`), /half done/, "work survives on the branch");
    sh(repo, "branch", "-D", job.branch!);
  }
});

test("a stopped worker whose files were never committed is also removable (cleanOne snapshots first)", () => {
  const { job } = startWorker(input(), { launch: fakeRunner });
  try {
    stopJob("coder", job.id);
    writeFileSync(join(job.tree!, "late.txt"), "written after the stop\n"); // a straggler wrote after stopJob's snapshot
    assert.notEqual(sh(job.tree!, "status", "--porcelain"), "");
    const r = cleanJobs("coder", { all: true });
    assert.deepEqual(r.removed, [job.id]);
    assert.match(sh(repo, "show", `${job.branch}:late.txt`), /written after/);
    sh(repo, "branch", "-D", job.branch!);
  } finally {
    cleanAll();
  }
});

test("workers cannot start workers, by env var or by identity", () => {
  process.env.FEED_AS = "coder~abc123";
  try {
    assert.throws(() => startWorker(input(), { launch: fakeRunner }), /workers cannot start workers/);
  } finally {
    delete process.env.FEED_AS;
  }
});

test("withStartLock steals a lock whose holder pid is dead", async () => {
  const { workersRoot, withStartLock } = await import("./workers.ts");
  const lock = join(workersRoot(), ".start-lock");
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, "pid"), "2147483646"); // no such process
  assert.equal(withStartLock(() => "ok"), "ok");
  assert.ok(!existsSync(lock), "released after stealing");
});
