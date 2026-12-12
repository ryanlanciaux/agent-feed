import { poolPrompt, poolStatus } from "./pool.ts";
import { effectivePool, encodeAgentsConfig } from "../src/shared/agents.ts";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AgentsConfigError, effectiveOrchestration, parseAgentsConfig, resolveLane, type AgentsConfig } from "../src/shared/agents.ts";
import { workerRefusal } from "../bin/feed.ts";
import { configuredPrompt } from "./launch.ts";
import {
  cleanJobs, finishPoolTurn, steerJob,
  jobChanges,
  listJobs,
  loadJob,
  markCollected,
  pruneExpired,
  resultText,
  runWorkerJob,
  startWorker,
  stopJob,
  waitForJobs,
  workerPrompt,
  type StartWorkerInput,
} from "./workers.ts";
import type { SessionTurnRequest, SessionTurnResult } from "./session-driver.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "feed-workers-")));
const projects = join(base, "projects");
const state = join(base, "state");
const repo = join(projects, "app");
const saved: Record<string, string | undefined> = {};
const ENV = ["FEED_STATE_DIR", "FEED_PROJECTS_DIR", "FEED_WORKER", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"];

const sh = (cwd: string, ...args: string[]): string => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

before(() => {
  for (const k of ENV) saved[k] = process.env[k];
  process.env.FEED_STATE_DIR = state;
  process.env.FEED_PROJECTS_DIR = projects;
  delete process.env.FEED_WORKER;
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

const config = (over: Record<string, unknown> = {}): AgentsConfig =>
  parseAgentsConfig({
    maxConcurrent: 3,
    agents: [
      {
        handle: "coder",
        name: "Coder",
        avatar: "C",
        color: "#1d9bf0",
        kind: "claude",
        model: "sonnet",
        role: "Write code.",
        enabled: true,
        routable: true,
        orchestration: {
          maxWorkers: 2,
          lanes: { simple: { model: "sonnet" }, complex: { model: "opus", description: "hard stuff" }, review: { agent: "reviewer" } },
          rules: ["Never share files between workers."],
          ...over,
        },
      },
      { handle: "reviewer", name: "Reviewer", avatar: "R", color: "#0a0", kind: "claude", model: "claude-opus-5-5", role: "Review code.", enabled: true, routable: true },
      { handle: "plain", name: "Plain", avatar: "P", color: "#999", kind: "claude", model: "sonnet", role: "No orchestration.", enabled: true, routable: true },
    ],
  });

// Each fake runner is a real sleeping process in its own group, so liveness checks and stopJob behave as they do for the real runner.
const sleepers: Array<ReturnType<typeof spawn>> = [];
const fakeRunner = (): number => {
  const child = spawn("sleep", ["600"], { detached: true, stdio: "ignore" });
  child.unref();
  sleepers.push(child);
  return child.pid!;
};
const noLaunch = { launch: fakeRunner };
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
  for (const j of listJobs()) {
    // finish anything fake-running so it can be cleaned
    if (j.status === "running") stopJob(j.owner, j.id);
  }
  cleanJobs("coder", { all: true, force: true });
};

test("orchestration config: parses, round-trips, and resolves lanes", () => {
  const cfg = config();
  const coder = cfg.agents[0]!;
  assert.deepEqual(Object.keys(coder.orchestration!.lanes), ["simple", "complex", "review"]);
  assert.deepEqual(resolveLane(cfg, coder, "simple"), { name: "simple", kind: "claude", model: "sonnet", description: "claude/sonnet", worktree: true });
  const review = resolveLane(cfg, coder, "review");
  assert.equal(review.agent, "reviewer");
  assert.equal(review.model, "claude-opus-5-5");
  assert.equal(review.worktree, false);
  assert.throws(() => resolveLane(cfg, coder, "nope"), /no lane 'nope' \(lanes: simple, complex, review\)/);
  assert.deepEqual(effectiveOrchestration(coder.orchestration!), {
    maxWorkers: 2,
    timeoutMinutes: 30,
    retainHours: 24,
    rules: ["Never share files between workers."],
  });
});

test("orchestration config: rejects bad lanes", () => {
  const bad = (orchestration: unknown, re: RegExp) => {
    const raw = JSON.parse(JSON.stringify(config())) as { agents: Array<Record<string, unknown>> };
    raw.agents[0]!.orchestration = orchestration;
    assert.throws(() => parseAgentsConfig(raw), (e: unknown) => e instanceof AgentsConfigError && re.test(e.message));
  };
  bad({ lanes: { x: { model: "gpt-9" } } }, /claude model must be one of/);
  bad({ lanes: { x: { kind: "grok", model: "sonnet" } } }, /grok model must be one of/);
  bad({ lanes: { x: { agent: "ghost" } } }, /no configured agent '@ghost'/);
  bad({ lanes: { x: { agent: "coder" } } }, /own owner/);
  bad({ lanes: { x: { agent: "reviewer", model: "opus" } } }, /either agent or kind\/model/);
  bad({ lanes: { x: {} } }, /needs an agent or a model/);
  bad({ lanes: {} }, /at least one lane/);
  bad({ lanes: { "Bad Name": { model: "opus" } } }, /lane names/);
  bad({ lanes: { x: { model: "opus" } }, maxWorkers: 99 }, /./);
});

test("orchestration config: an owner cannot be another owner's lane target", () => {
  const raw = JSON.parse(JSON.stringify(config())) as { agents: Array<Record<string, unknown>> };
  raw.agents[1]!.orchestration = { lanes: { x: { model: "opus" } } };
  assert.throws(() => parseAgentsConfig(raw), /itself an owner/);
});

test("the shipped agents.example.json gives @coder simple, complex and review lanes", async () => {
  const { loadAgentsConfig, EXAMPLE_AGENTS } = await import("./config.ts");
  const coder = loadAgentsConfig(EXAMPLE_AGENTS()).agents.find((a) => a.handle === "coder")!;
  const cfg = loadAgentsConfig(EXAMPLE_AGENTS());
  assert.equal(resolveLane(cfg, coder, "simple").model, "sonnet");
  assert.equal(resolveLane(cfg, coder, "complex").model, "opus");
  assert.equal(resolveLane(cfg, coder, "review").agent, "reviewer");
});

test("configuredPrompt injects lanes, caps and rules for an owner and nothing for other agents", () => {
  const cfg = config();
  const owner = configuredPrompt(cfg.agents[0]!, "p1", "thread", "do it", undefined, cfg);
  assert.match(owner, /accountable owner/);
  assert.match(owner, /- simple → claude\/sonnet, own git worktree/);
  assert.match(owner, /- complex → claude\/opus.*hard stuff/);
  assert.match(owner, /- review → claude\/claude-opus-5-5 \(@reviewer\), runs where you point it/);
  assert.match(owner, /work start --lane <lane> --parent p1/);
  assert.match(owner, /Up to 2 at once/);
  assert.match(owner, /- Never share files between workers\./);
  assert.match(owner, /How to act:/);
  const plain = configuredPrompt(cfg.agents[2]!, "p1", "thread", "do it", undefined, cfg);
  assert.doesNotMatch(plain, /Orchestration/);
  assert.doesNotMatch(plain, /work start/);
});

test("FEED_WORKER guard: workers cannot write to the feed, spawn, or delegate; reads stay open", () => {
  const w = { FEED_WORKER: "1", FEED_WORKER_OWNER: "coder" };
  const none = new Map<string, string | true>();
  for (const cmd of ["post", "reply", "spawn", "plan", "explain", "reel", "routine", "remember", "work"]) {
    assert.match(workerRefusal(cmd, none, undefined, w) ?? "", new RegExp(`feed ${cmd}" is not allowed`), cmd);
  }
  assert.match(workerRefusal("notes", new Map([["--append", "x"]]), undefined, w) ?? "", /refused/);
  assert.match(workerRefusal("notes", new Map([["--set", "x"]]), undefined, w) ?? "", /refused/);
  assert.match(workerRefusal("session", none, "reset", w) ?? "", /refused/);
  for (const cmd of ["thread", "show", "feed", "recall", "entity", "whoami", "agents", "notes", "help"]) {
    assert.equal(workerRefusal(cmd, none, undefined, w), null, cmd);
  }
  assert.equal(workerRefusal("post", none, undefined, {}), null);
});

test("startWorker: creates a worktree branch, records the job, and launches the runner", () => {
  const launched: string[] = [];
  const { job, warnings } = startWorker(input({ parentId: "p9" }), { launch: (id) => (launched.push(id), fakeRunner()) });
  try {
    assert.deepEqual(launched, [job.id]);
    assert.deepEqual(warnings, []);
    assert.equal(job.status, "running");
    assert.equal(job.branch, `feed-work/${job.id}`);
    assert.equal(job.workdir, job.tree);
    assert.equal(job.parentId, "p9");
    assert.ok(existsSync(join(job.tree!, "a.txt")));
    assert.equal(sh(repo, "rev-parse", "--verify", job.branch!), sh(repo, "rev-parse", "HEAD"));
    assert.ok((loadJob(job.id)?.pid ?? 0) > 0);
  } finally {
    cleanAll();
  }
});

test("startWorker: a lane without worktree (or --no-worktree) runs in place; non-git dirs warn", () => {
  const review = startWorker(input({ lane: "review" }), noLaunch);
  assert.equal(review.job.branch, null);
  assert.equal(review.job.workdir, repo);
  assert.equal(review.job.model, "claude-opus-5-5");
  assert.match(review.job.laneRole ?? "", /Review code/);
  const inPlace = startWorker(input({ isolate: false }), noLaunch);
  assert.equal(inPlace.job.branch, null);
  const plainDir = join(projects, "notgit");
  mkdirSync(plainDir, { recursive: true });
  cleanAll();
  const w = startWorker(input({ cwd: plainDir }), noLaunch);
  assert.match(w.warnings[0] ?? "", /not a git repository/);
  assert.equal(w.job.workdir, plainDir);
  cleanAll();
});

test("startWorker: enforces maxWorkers, the owner check, unknown lanes, cwd confinement and the worker depth cap", () => {
  try {
    startWorker(input(), noLaunch);
    startWorker(input(), noLaunch);
    assert.throws(() => startWorker(input(), noLaunch), /already has 2 running workers \(maxWorkers 2\)/);
  } finally {
    cleanAll();
  }
  assert.throws(() => startWorker(input({ owner: "plain" }), noLaunch), /not an orchestrator/);
  assert.throws(() => startWorker(input({ owner: "ghost" }), noLaunch), /not an orchestrator/);
  assert.throws(() => startWorker(input({ lane: "nope" }), noLaunch), /no lane 'nope'/);
  assert.throws(() => startWorker(input({ task: "  " }), noLaunch), /task is empty/);
  assert.throws(() => startWorker(input({ cwd: tmpdir() }), noLaunch), /must be under/);
  process.env.FEED_WORKER = "1";
  try {
    assert.throws(() => startWorker(input(), noLaunch), /workers cannot start workers/);
  } finally {
    delete process.env.FEED_WORKER;
  }
  assert.equal(listJobs().length, 0);
});

test("startWorker: a failed launch leaves no worktree, branch or job behind", () => {
  assert.throws(() => startWorker(input(), { launch: () => { throw new Error("boom"); } }), /boom/);
  assert.equal(listJobs().length, 0);
  assert.equal(sh(repo, "branch", "--list", "feed-work/*"), "");
  assert.equal(sh(repo, "worktree", "list").split("\n").length, 1);
});

test("runWorkerJob: one silent turn through the session driver with FEED_WORKER set", async () => {
  const { job } = startWorker(input(), noLaunch);
  try {
    let seen: SessionTurnRequest | undefined;
    const done = await runWorkerJob(job.id, {
      runTurn: async (req) => {
        seen = req;
        writeFileSync(join(req.cwd!, "b.txt"), "two\n"); // forgets to commit
        return { ok: true, refused: false, code: 0, result: "added b.txt", error: "", sessionId: "s1" };
      },
    });
    assert.equal(done.status, "done");
    assert.equal(done.sessionId, "s1");
    assert.equal(resultText(job.id).trim(), "added b.txt");
    assert.equal(seen?.kind, "claude");
    assert.equal(seen?.model, "sonnet");
    assert.equal(seen?.cwd, job.tree);
    assert.equal(seen?.feedAs, `coder~${job.id}`, "workers get their own identity; the server refuses its writes");
    assert.equal(seen?.timeoutMs, 30 * 60_000);
    assert.deepEqual(seen?.extraEnv, { FEED_WORKER: "1", FEED_WORKER_ID: job.id, FEED_WORKER_OWNER: "coder" });
    assert.match(seen?.prompt ?? "", /silent background worker/);
    assert.match(seen?.prompt ?? "", /add a thing/);
    assert.match(seen?.prompt ?? "", new RegExp(`branch ${job.branch}`));
    // the safety net committed the forgotten file
    const ch = jobChanges(loadJob(job.id)!);
    assert.equal(ch?.commits.length, 1);
    assert.match(ch?.diffstat ?? "", /b\.txt/);
    assert.equal(ch?.dirty, false);
  } finally {
    cleanAll();
  }
});

test("runWorkerJob: model-guard refusals, timeouts and crashes become distinct statuses", async () => {
  const cases: Array<[Partial<SessionTurnResult> | "throw", string, RegExp]> = [
    [{ refused: true, ok: false, error: "MODEL_GUARD REFUSED" }, "refused", /MODEL_GUARD/],
    [{ ok: false, error: "timed out" }, "timeout", /timed out/],
    [{ ok: false, error: "exit 1" }, "failed", /exit 1/],
    ["throw", "failed", /spawn ENOENT/],
  ];
  for (const [outcome, status, err] of cases) {
    const { job } = startWorker(input({ lane: "review" }), noLaunch);
    const r = await runWorkerJob(job.id, {
      runTurn: async () => {
        if (outcome === "throw") throw new Error("spawn ENOENT");
        return { ok: false, refused: false, code: 1, result: "", error: "", sessionId: null, ...outcome };
      },
    });
    assert.equal(r.status, status);
    assert.match(r.error, err);
    cleanAll();
  }
});

test("runWorkerJob: a stopped job keeps its stopped status", async () => {
  const sleeper = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
  try {
    const { job } = startWorker(input(), { launch: () => sleeper.pid! });
    const stopped = stopJob("coder", job.id);
    assert.equal(stopped.status, "stopped");
    const after = await runWorkerJob(job.id, { runTurn: async () => ({ ok: true, refused: false, code: 0, result: "late", error: "", sessionId: null }) });
    assert.equal(after.status, "stopped");
    assert.equal(loadJob(job.id)?.status, "stopped");
    await new Promise((r) => sleeper.once("exit", r));
    assert.equal(sleeper.signalCode, "SIGTERM");
  } finally {
    sleeper.kill("SIGKILL");
    cleanAll();
  }
});

test("a running job whose runner died is reported failed, not running forever", () => {
  const dead = spawn("true", [], { stdio: "ignore" });
  const pid = dead.pid!;
  return new Promise<void>((done) =>
    dead.once("exit", () => {
      const { job } = startWorker(input(), { launch: () => pid });
      const [seen] = listJobs("coder");
      assert.equal(seen?.id, job.id);
      assert.equal(seen?.status, "failed");
      assert.match(seen?.error ?? "", /without reporting/);
      cleanAll();
      done();
    }),
  );
});

test("waitForJobs: returns pending at the deadline and finished once runners report", async () => {
  const a = startWorker(input(), noLaunch).job;
  const b = startWorker(input({ lane: "review" }), noLaunch).job;
  try {
    const early = await waitForJobs("coder", [], { timeoutMs: 0 });
    assert.deepEqual(early.pending.map((j) => j.id).sort(), [a.id, b.id].sort());
    assert.equal(early.finished.length, 0);
    await runWorkerJob(a.id, { runTurn: async () => ({ ok: true, refused: false, code: 0, result: "ok", error: "", sessionId: null }) });
    const mid = await waitForJobs("coder", [a.id, b.id], { timeoutMs: 0 });
    assert.deepEqual(mid.finished.map((j) => j.id), [a.id]);
    assert.deepEqual(mid.pending.map((j) => j.id), [b.id]);
    await runWorkerJob(b.id, { runTurn: async () => ({ ok: true, refused: false, code: 0, result: "ok", error: "", sessionId: null }) });
    const all = await waitForJobs("coder", [a.id, b.id], { timeoutMs: 5000, pollMs: 10 });
    assert.equal(all.pending.length, 0);
    assert.equal(all.finished.length, 2);
    await assert.rejects(waitForJobs("coder", ["abcdef"], { timeoutMs: 0 }), /no worker abcdef/);
  } finally {
    cleanAll();
  }
});

test("cleanJobs: collected only by default, running jobs are never touched, unmerged branches survive", async () => {
  const done = (id: string) => runWorkerJob(id, { runTurn: async () => ({ ok: true, refused: false, code: 0, result: "ok", error: "", sessionId: null }) });
  const a = startWorker(input(), noLaunch).job;
  const b = startWorker(input(), noLaunch).job;
  try {
    await done(a.id);
    // a commits real work on its branch
    writeFileSync(join(a.tree!, "work.txt"), "w\n");
    sh(a.tree!, "add", "-A");
    sh(a.tree!, "commit", "-q", "-m", "worker change");

    assert.deepEqual(cleanJobs("coder", {}).removed, [], "nothing collected yet");
    markCollected(a.id);
    const running = cleanJobs("coder", { ids: [b.id] });
    assert.deepEqual(running.skipped.map((s) => s.reason), ["still running; stop it first"]);

    const r = cleanJobs("coder", {});
    assert.deepEqual(r.removed, [a.id]);
    assert.deepEqual(r.keptBranches, [a.branch]);
    assert.ok(!existsSync(a.tree!), "worktree removed");
    assert.equal(loadJob(a.id), null);
    assert.equal(sh(repo, "branch", "--list", a.branch!).includes(a.branch!), true, "unmerged branch kept");

    // merging makes the branch disposable
    sh(repo, "merge", "-q", "--no-edit", a.branch!);
    const again = startWorker(input(), noLaunch).job;
    await done(again.id);
    markCollected(again.id);
    assert.deepEqual(cleanJobs("coder", {}).removed, [again.id]);
    sh(repo, "reset", "-q", "--hard", "HEAD~1");
    sh(repo, "branch", "-D", a.branch!);
  } finally {
    cleanAll();
  }
});

test("cleanJobs: a dirty worktree needs --force, and --force drops an unmerged branch", async () => {
  const { job } = startWorker(input(), noLaunch);
  try {
    await runWorkerJob(job.id, { runTurn: async () => ({ ok: true, refused: false, code: 0, result: "ok", error: "", sessionId: null }) });
    writeFileSync(join(job.tree!, "dirty.txt"), "x\n");
    const soft = cleanJobs("coder", { all: true });
    assert.equal(soft.removed.length, 0);
    assert.match(soft.skipped[0]?.reason ?? "", /use --force/);
    assert.ok(existsSync(job.tree!));
    sh(job.tree!, "add", "-A");
    sh(job.tree!, "commit", "-q", "-m", "wip");
    const hard = cleanJobs("coder", { all: true, force: true });
    assert.deepEqual(hard.removed, [job.id]);
    assert.equal(sh(repo, "branch", "--list", job.branch!), "");
  } finally {
    cleanAll();
  }
});

test("pruneExpired: only finished jobs past retention go, and unmerged work is never forced away", async () => {
  const old = startWorker(input(), noLaunch).job;
  const fresh = startWorker(input({ lane: "review" }), noLaunch).job;
  try {
    await runWorkerJob(old.id, { runTurn: async () => ({ ok: true, refused: false, code: 0, result: "ok", error: "", sessionId: null }) });
    const finished = loadJob(old.id)!;
    const later = Date.parse(finished.finishedAt!) + 25 * 3_600_000;
    assert.equal(pruneExpired("coder", 24 * 3_600_000, Date.parse(finished.finishedAt!) + 3_600_000), 0);
    assert.equal(pruneExpired("coder", 0, later), 0, "retainHours 0 disables pruning");
    assert.equal(pruneExpired("coder", 24 * 3_600_000, later), 1);
    assert.equal(loadJob(old.id), null);
    assert.ok(loadJob(fresh.id), "running job untouched");
  } finally {
    cleanAll();
  }
});

test("workerPrompt: tells the worker it is silent, where it works, and what to report", () => {
  const { job } = startWorker(input({ lane: "review" }), noLaunch);
  try {
    const p = workerPrompt(job);
    assert.match(p, /^Review code\./);
    assert.match(p, /never post/);
    assert.match(p, /working directly in /);
    assert.match(p, /last message is delivered to @coder verbatim/);
  } finally {
    cleanAll();
  }
});

const primaryConfig: AgentsConfig = { agents: [], maxConcurrent: 3, dispatcher: { kind: "codex", model: "gpt-6.3-astra" } };
const defaultPool = effectivePool(primaryConfig);
const poolInput = input({ config: primaryConfig, owner: "dispatcher", lane: "", parentId: "request", readOnly: true });

test("the primary can work with no specialists, and ordinary posts use natural delegation guidance", () => {
  const pool = { ...defaultPool, mode: "max" as const };
  const config = { ...primaryConfig, pool };
  assert.deepEqual(parseAgentsConfig(encodeAgentsConfig(config)), config);
  const prompt = poolPrompt(config, "request", []);
  assert.match(prompt, /parallelize as much as possible/);
  assert.match(prompt, /--parent request/);
  assert.match(prompt, /Maximize useful/);
  assert.throws(() => parseAgentsConfig({ ...config, pool: { ...pool, entries: [...pool.entries, ...pool.entries] } }), /duplicate pool/);
  assert.throws(() => startWorker({ ...poolInput, config: { ...config, pool: { ...pool, mode: "solo" } } }, noLaunch), /solo/);
});

test("pool enforces enabled entries, model mixing and capacity under the start lock", () => {
  const pool = { ...defaultPool, maxWorkers: 2, entries: [
    { ...defaultPool.entries[0]!, capacity: 1 },
    { id: "other", kind: "claude" as const, model: "sonnet", capacity: 2, enabled: true },
    { ...defaultPool.entries[0]!, id: "disabled", enabled: false },
  ] };
  const req = { ...poolInput, config: { ...primaryConfig, pool } };
  const mixed = { ...req, config: { ...primaryConfig, pool: { ...pool, allowMixed: true } } };
  try {
    const first = startWorker(req, noLaunch).job;
    assert.equal(first.confine, "read-only");
    assert.throws(() => startWorker(req, noLaunch), /capacity/);
    assert.throws(() => startWorker({ ...mixed, lane: "disabled" }, noLaunch), /unavailable/);
    const second = startWorker({ ...mixed, parentId: "another" }, noLaunch).job;
    assert.equal(second.kind, "claude");
    assert.throws(() => startWorker(mixed, noLaunch), /capacity/);
    assert.equal(poolStatus(mixed.config, listJobs()).slots, 0);
    finishPoolTurn("request", true);
    assert.equal(loadJob(first.id)?.status, "stopped");
    assert.equal(loadJob(second.id)?.status, "running");
  } finally {
    finishPoolTurn("request", true);
    finishPoolTurn("another", true);
    cleanJobs("dispatcher", { all: true });
  }
});

test("queued directions reach the next confined turn and cleanup retains reports and unmerged work", async () => {
  const { job } = startWorker({ ...poolInput, readOnly: false, assignment: "Test assignment" }, noLaunch);
  try {
    let runs = 0;
    await runWorkerJob(job.id, { runTurn: async req => {
      assert.equal(req.confine, "workspace");
      if (++runs === 1) {
        assert.throws(() => steerJob("coder", job.id, "wrong owner"));
        steerJob(job.owner, job.id, "also check mobile");
        writeFileSync(join(req.cwd!, "pool-change.txt"), "example");
      } else {
        assert.match(req.prompt, /also check mobile/);
        assert.match(req.prompt, /first report/);
      }
      return { ok: true, code: 0, refused: false, sessionId: null, result: runs === 1 ? "first report" : "combined", error: "" };
    } });
    assert.equal(runs, 2);
    assert.throws(() => steerJob(job.owner, job.id, "too late"));
    finishPoolTurn("request", false);
    assert.ok(existsSync(job.tree!));
    finishPoolTurn("request", true);
    assert.ok(!existsSync(job.tree!));
    assert.equal(resultText(job.id).trim(), "combined");
    assert.equal(sh(repo, "show", job.branch + ":pool-change.txt"), "example");
  } finally {
    cleanJobs("dispatcher", { all: true, force: true });
  }
});

test("agy and Grok pool jobs use private Git trees and sandboxed CLI modes even for review", async t => {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  process.env.HOME = base;
  delete process.env.FEED_GUARD_BIN;
  process.env.FEED_UNATTENDED = "1";
  for (const kind of ["agy", "grok"] as const) {
    const model = kind === "agy" ? "gemini-4-neon-xhigh" : "grok-4.7";
    const config = parseAgentsConfig({ agents: [], dispatcher: { kind, model }, maxConcurrent: 2 });
    const req = { ...poolInput, config };
    assert.throws(() => startWorker({ ...req, isolate: false }, noLaunch), /private Git/);
    const bin = join(base, kind);
    process.env[kind === "agy" ? "FEED_AGY_BIN" : "FEED_GROK_BIN"] = bin;
    const args = join(base, "flags");
    writeFileSync(bin, `#!/bin/sh
printf '%s\\n' "$@" > "${args}"
echo '${kind === "agy" ? '{"response":"OK","status":"SUCCESS"}' : 'OK'}'
`, { mode: 0o700 });
    for (const readOnly of [true, false]) {
      const { job } = startWorker({ ...req, readOnly }, noLaunch);
      try {
        assert.ok(job.tree && job.workdir !== repo);
        const finished = await runWorkerJob(job.id);
        assert.equal(finished.status, "done", finished.error);
        const flags = readFileSync(args, "utf8").split("\n");
        assert.ok(flags.includes("--sandbox") && flags.includes(model));
        assert.ok(flags.includes(readOnly ? "plan" : kind === "agy" ? "accept-edits" : "acceptEdits"));
        assert.ok(!flags.includes("--always-approve") && !flags.includes("--dangerously-skip-permissions"));
      } finally {
        finishPoolTurn("request", true);
        cleanJobs("dispatcher", { all: true, force: true });
      }
      assert.ok(!existsSync(job.tree!));
    }
  }
});
