import { poolStatus } from "./pool.ts";
import { launchPoolRunner } from "./pool-hc.ts";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import {
  agentByHandle,
  needsPrivateTree,
  effectiveOrchestration,
  resolveLane,
  WORKER_HARD_CAP,
  type AgentKind,
  type AgentsConfig,
  type ConfiguredAgent,
  type ResolvedLane,
} from "../src/shared/agents.ts";
import { FEED_BIN, projectsDir, REPO, scrubbedEnv, stateDir } from "./herdr.ts";
import { runSessionTurn, type SessionTurnRequest, type SessionTurnResult } from "./session-driver.ts";

/**
 * Silent workers for an orchestrating owner agent.
 *
 * `feed work start` records a job under <stateDir>/workers/<id>/ and launches a detached runner (dispatcher/worker-run.ts). The runner executes one
 * headless turn through runSessionTurn, so model-guard and API-key scrubbing apply exactly as they do for every other agent turn. Workers run with
 * FEED_WORKER=1 and the identity FEED_AS=<owner>~<id>. The CLI refuses every write for them, and the server refuses writes from that identity (or from
 * any request carrying the worker header), so unsetting the env var or calling the API directly still cannot post as the owner. Only the owner speaks
 * in the feed, and delegation stops at depth 1. Code lands through a per-job git worktree on branch feed-work/<id>; the owner merges.
 * A worker that runs in the owner's live tree (lane worktree: false, or isolation off) never gets skip-permissions: see WorkerJob.confine.
 */

export type WorkerStatus = "running" | "done" | "failed" | "timeout" | "refused" | "stopped";
const TERMINAL: ReadonlySet<WorkerStatus> = new Set(["done", "failed", "timeout", "refused", "stopped"]);
export const isTerminal = (s: WorkerStatus): boolean => TERMINAL.has(s);

export interface WorkerJob {
  readonly pendingNotes?: readonly string[];
  readonly id: string;
  readonly owner: string;
  readonly lane: string;
  readonly kind: AgentKind;
  readonly model: string;
  /** Role text of the feed agent the lane points at, if any. */
  readonly laneRole: string | null;
  readonly assignment?: string;
  readonly task: string;
  readonly parentId: string | null;
  /** Directory the owner asked for. */
  readonly cwd: string;
  /** Directory the worker actually runs in (the worktree, or cwd when isolation is off). */
  readonly workdir: string;
  readonly repo: string | null;
  readonly branch: string | null;
  readonly base: string | null;
  readonly tree: string | null;
  readonly feedUrl: string;
  readonly timeoutMs: number;
  /** Set when the worker runs in a tree the owner is using: "read-only" for in-place lanes (review), "workspace" for an edit lane with isolation off. */
  readonly confine?: "read-only" | "workspace" | null;
  readonly status: WorkerStatus;
  readonly pid: number | null;
  readonly createdAt: string;
  readonly finishedAt: string | null;
  readonly collected: boolean;
  readonly error: string;
  readonly sessionId: string | null;
}

export const workersRoot = (): string => resolve(stateDir(), "workers");
const jobDir = (id: string): string => resolve(workersRoot(), id);
const ID_RE = /^[0-9a-f]{6}$/;

function git(cwd: string, args: ReadonlyArray<string>): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function gitOk(cwd: string, args: ReadonlyArray<string>): boolean {
  try {
    git(cwd, args);
    return true;
  } catch {
    return false;
  }
}

function writeJob(job: WorkerJob): void {
  const dir = jobDir(job.id);
  mkdirSync(dir, { recursive: true });
  const tmp = resolve(dir, `job.json.${process.pid}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(job, null, 2)}\n`);
  renameSync(tmp, resolve(dir, "job.json"));
}

const sleepSync = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/** Cross-process mutex (mkdir is atomic) so the cap check and the job write in startWorker cannot interleave across parallel `work start` calls. The holder records its pid; a lock whose holder is dead is stolen. */
export function withStartLock<T>(fn: () => T): T {
  mkdirSync(workersRoot(), { recursive: true });
  const lock = resolve(workersRoot(), ".start-lock");
  const pidFile = resolve(lock, "pid");
  const deadline = Date.now() + 15_000;
  for (;;) {
    try {
      mkdirSync(lock);
      writeFileSync(pidFile, String(process.pid));
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      if (lockHolderDead(lock, pidFile)) rmSync(lock, { recursive: true, force: true });
      else if (Date.now() > deadline) throw new Error("timed out waiting for another `feed work start` to finish");
      sleepSync(15);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/** True when the lock's recorded pid is gone. A lock with no pid yet belongs to a holder between mkdir and its pid write; it is only dead if that gap has lasted seconds. */
function lockHolderDead(lock: string, pidFile: string): boolean {
  try {
    const pid = Number.parseInt(readFileSync(pidFile, "utf8"), 10);
    if (Number.isInteger(pid) && pid > 0) return !pidAlive(pid);
  } catch {
    // no pid file yet
  }
  try {
    return Date.now() - statSync(lock).mtimeMs > 5_000;
  } catch {
    return false; // released meanwhile
  }
}

export function loadJob(id: string): WorkerJob | null {
  if (!ID_RE.test(id)) return null;
  try {
    return JSON.parse(readFileSync(resolve(jobDir(id), "job.json"), "utf8")) as WorkerJob;
  } catch {
    return null;
  }
}

function pidAlive(pid: number | null): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** How long a job may sit with pid null while startWorker launches its runner. Past this, no runner is coming. */
const LAUNCH_GRACE_MS = 30_000;

/** A running job whose runner is gone (crash, reboot, kill -9) is failed, not running forever. A job still being launched (pid null) is left alone. */
function reconcile(job: WorkerJob, nowMs = Date.now()): WorkerJob {
  if (job.status !== "running" || pidAlive(job.pid)) return job;
  if (job.pid === null && nowMs - Date.parse(job.createdAt) < LAUNCH_GRACE_MS) return job;
  // The runner may have finalized between our read and the pid check.
  const fresh = loadJob(job.id) ?? job;
  if (fresh.status !== "running") return fresh;
  const next: WorkerJob = { ...fresh, status: "failed", finishedAt: new Date().toISOString(), error: "worker process exited without reporting a result" };
  writeJob(next);
  return next;
}

export function listJobs(owner?: string): WorkerJob[] {
  const root = workersRoot();
  if (!existsSync(root)) return [];
  const out: WorkerJob[] = [];
  for (const id of readdirSync(root)) {
    const job = loadJob(id);
    if (job && (owner === undefined || job.owner === owner)) out.push(reconcile(job));
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function resultText(id: string): string {
  try {
    return readFileSync(resolve(jobDir(id), "result.md"), "utf8");
  } catch {
    return "";
  }
}

/** A path a worker may run in: under the projects dir, or inside the workers area (so a reviewer can look at another worker's tree). */
function allowedCwd(dir: string): string {
  const real = realpathSync(resolve(dir));
  const roots = [projectsDir(), workersRoot()].map((r) => (existsSync(r) ? realpathSync(r) : r));
  if (!roots.some((r) => real === r || real.startsWith(r + sep))) {
    throw new Error(`cwd ${real} must be under ${projectsDir()}`);
  }
  return real;
}

export interface StartWorkerInput {
  readonly readOnly?: boolean;
  readonly config: AgentsConfig;
  readonly owner: string;
  readonly lane: string;
  readonly assignment?: string;
  readonly task: string;
  readonly parentId?: string | null;
  readonly cwd: string;
  readonly isolate?: boolean;
  readonly feedUrl: string;
}

export interface StartWorkerDeps {
  /** Launches the detached runner for a job and returns its pid. */
  readonly launch?: (id: string) => number;
  readonly now?: () => Date;
}

export interface StartedWorker {
  readonly job: WorkerJob;
  readonly warnings: ReadonlyArray<string>;
  readonly pruned: number;
}

export function launchRunner(id: string): number {
  const dir = jobDir(id);
  mkdirSync(dir, { recursive: true });
  const log = openSync(resolve(dir, "runner.log"), "a");
  try {
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", resolve(REPO, "dispatcher/worker-run.ts"), id], {
      cwd: REPO,
      env: scrubbedEnv(),
      detached: true,
      stdio: ["ignore", log, log],
    });
    child.unref();
    if (!child.pid) throw new Error("could not launch the worker runner");
    return child.pid;
  } finally {
    closeSync(log);
  }
}

export function startWorker(input: StartWorkerInput, deps: StartWorkerDeps = {}): StartedWorker {
  if (process.env.FEED_WORKER || process.env.FEED_AS?.includes("~")) throw new Error("workers cannot start workers");
  const task = input.task.trim();
  if (!task) throw new Error("task is empty");
  if (input.owner === "dispatcher") {
    if (!input.parentId || (process.env.FEED_POOL_PARENT && process.env.FEED_POOL_PARENT !== input.parentId))
      throw new Error("pool workers require --parent for the current post");
    return withStartLock(() => {
      const { pool, entries } = poolStatus(input.config, listJobs());
      if (pool.mode === "solo") throw new Error("solo mode disables the pool");
      const entry = entries.find(e => (!input.lane || e.id === input.lane) && e.available > 0);
      if (!entry) throw new Error("pool entry unavailable or at capacity, check feed pool");
      const lane = { name: entry.id, kind: entry.kind, model: entry.model, description: "", worktree: !input.readOnly };
      const orch = effectiveOrchestration({ lanes: {}, maxWorkers: pool.maxWorkers, ...(pool.autoCleanup ? {} : { retainHours: 0 }) });
      return startLocked(input, deps, lane, task, orch, deps.now ?? (() => new Date()));
    });
  }
  const owner = agentByHandle(input.config, input.owner);
  if (!owner?.orchestration) throw new Error(`@${input.owner} is not an orchestrator (add an orchestration block to its agents.json entry)`);
  if (!owner.enabled) throw new Error(`@${input.owner} is disabled`);
  const lane = resolveLane(input.config, owner, input.lane);
  const orch = effectiveOrchestration(owner.orchestration);
  const now = deps.now ?? (() => new Date());

  return withStartLock(() => startLocked(input, deps, lane, task, orch, now));
}

function startLocked(
  input: StartWorkerInput,
  deps: StartWorkerDeps,
  lane: ResolvedLane,
  task: string,
  orch: ReturnType<typeof effectiveOrchestration>,
  now: () => Date,
): StartedWorker {
  const pruned = pruneExpired(input.owner, orch.retainHours * 3_600_000, now().getTime());

  const running = listJobs().filter((j) => j.status === "running");
  const mine = running.filter((j) => j.owner === input.owner).length;
  if (mine >= orch.maxWorkers) throw new Error(`@${input.owner} already has ${mine} running workers (maxWorkers ${orch.maxWorkers}); wait for one with: feed work wait`);
  if (running.length >= WORKER_HARD_CAP) throw new Error(`${running.length} workers are running across all owners (hard cap ${WORKER_HARD_CAP}); wait for one to finish`);

  const cwd = allowedCwd(input.cwd);
  const warnings: string[] = [];
  const id = freshId();
  let repo: string | null = null;
  let branch: string | null = null;
  let base: string | null = null;
  let tree: string | null = null;
  let workdir = cwd;
  const pooled = input.owner === "dispatcher";
  const privateOnly = pooled && needsPrivateTree(lane.kind);
  const needsTree = lane.worktree || privateOnly;
  const isolated = needsTree && input.isolate !== false && gitOk(cwd, ["rev-parse", "--git-dir"]);
  if (privateOnly && !isolated) throw new Error(`${lane.kind} needs a private Git worktree, including for reviews`);
  if (privateOnly && !lane.worktree) warnings.push("Reviewing committed HEAD in a separate worktree. Local changes are excluded.");
  if (pooled && lane.worktree && !isolated) throw new Error("pool edits require an isolated Git worktree, use --read-only for inspection");
  // Anything running in a tree the owner is using is confined; only a private worktree gets the unattended full-access mode.
  const confine: "read-only" | "workspace" | null = !lane.worktree ? "read-only" : isolated && !pooled ? null : "workspace";
  if (confine && !privateOnly && needsPrivateTree(lane.kind)) {
    throw new Error(`lane '${lane.name}' runs in place and ${lane.kind} cannot be confined to ${confine}; point the lane at a claude or codex agent, or give it a worktree`);
  }
  if (needsTree && input.isolate !== false) {
    if (isolated) {
      repo = git(cwd, ["rev-parse", "--show-toplevel"]);
      base = git(repo, ["rev-parse", "HEAD"]);
      branch = `feed-work/${id}`;
      tree = resolve(jobDir(id), "tree");
      mkdirSync(jobDir(id), { recursive: true });
      git(repo, ["worktree", "add", "-q", "-b", branch, tree, base]);
      const sub = relative(realpathSync(repo), cwd);
      workdir = sub ? resolve(tree, sub) : tree;
    } else {
      warnings.push(`${cwd} is not a git repository; the worker edits it in place with no isolation (no skip-permissions: it gets an edit-only tool set)`);
    }
  }

  const job: WorkerJob = {
    id,
    owner: input.owner,
    ...(pooled ? { assignment: input.assignment?.replace(/\s+/g, " ").trim().slice(0, 96) || (input.readOnly ? "Investigation" : "Implementation") } : {}),
    lane: lane.name,
    kind: lane.kind,
    model: lane.model,
    laneRole: lane.role ?? null,
    task,
    parentId: input.parentId ?? null,
    cwd,
    workdir,
    repo,
    branch,
    base,
    tree,
    feedUrl: input.feedUrl,
    timeoutMs: orch.timeoutMinutes * 60_000,
    confine,
    status: "running",
    pid: null,
    createdAt: now().toISOString(),
    finishedAt: null,
    collected: false,
    error: "",
    sessionId: null,
  };
  writeJob(job);
  try {
    const pid = (deps.launch ?? (pooled ? launchPoolRunner : launchRunner))(id);
    const current = loadJob(id) ?? job; // the runner may already have moved on; keep whatever it wrote
    const started = { ...current, pid };
    writeJob(started);
    return { job: started, warnings, pruned };
  } catch (e) {
    removeWorktree(job, true);
    if (repo && branch) gitOk(repo, ["branch", "-D", branch]);
    rmSync(jobDir(id), { recursive: true, force: true });
    throw e;
  }
}

function freshId(): string {
  for (;;) {
    const id = randomBytes(3).toString("hex");
    if (!existsSync(jobDir(id))) return id;
  }
}

export function workerPrompt(job: WorkerJob): string {
  const where = job.branch
    ? `You are in an isolated git worktree on branch ${job.branch} (based on ${job.base?.slice(0, 8)}). Commit your work on this branch with clear messages. Do not switch branches, push, or touch other worktrees.`
    : `You are working directly in ${job.workdir}. Other workers may be editing nearby, so keep changes small and tightly scoped.`;
  return [
    job.laneRole?.trim() ?? "",
    ``,
    `You are a silent background worker (lane "${job.lane}") for @${job.owner} in agent-feed. @${job.owner} owns this task and posts the one rollup, so you never post.`,
    `Do not run "${FEED_BIN}" post, reply, spawn, explain, reel, remember, notes or work: they refuse inside a worker. Reading is fine (feed recall, thread, show).`,
    confineOf(job) === "read-only" ? `You are working directly in ${job.workdir}. Inspect only. Do not change files.` : where,
    `Stay in scope. Run the tests you can. Do not start sub-agents of your own for feed work.`,
    ``,
    `Task:`,
    job.task,
    ``,
    `When you finish, your last message is delivered to @${job.owner} verbatim. Make it a short report: what changed, which files, which tests ran and how they ended, and anything blocking or unfinished.`,
  ]
    .filter((l, i) => l !== "" || i > 0)
    .join("\n");
}

/** The worker's own feed identity. The server refuses every write from a `~` identity, so a worker cannot post as its owner. */
export const workerIdentity = (job: Pick<WorkerJob, "owner" | "id">): string => `${job.owner}~${job.id}`;

/** Jobs written before `confine` existed fall back to the safe reading: no private tree means read-only. */
export const confineOf = (job: WorkerJob): "read-only" | "workspace" | null => (job.confine === undefined ? (job.tree ? null : "read-only") : job.confine);

export interface RunWorkerDeps {
  readonly runTurn?: (req: SessionTurnRequest) => Promise<SessionTurnResult>;
}

export function steerJob(owner: string, id: string, note: string): WorkerJob {
  if (!note.trim() || note.length > 4000) throw new Error("Steering requires 1–4000 characters");
  return withStartLock(() => {
    const job = loadJob(id);
    if (!job || job.owner !== owner || job.status !== "running") throw new Error("Worker is no longer running");
    const next = { ...job, pendingNotes: [...(job.pendingNotes ?? []), note.trim()] };
    writeJob(next);
    return next;
  });
}

/** Serialize completion with steering. Follow-ups reuse the workspace and report within the same time budget. */
export async function runWorkerJob(id: string, deps: RunWorkerDeps = {}): Promise<WorkerJob> {
  const job = loadJob(id);
  if (!job) throw new Error(`no worker job ${id}`);
  if (job.status !== "running") return job;
  const runTurn = deps.runTurn ?? runSessionTurn;
  const deadline = Date.now() + job.timeoutMs;
  let prompt = workerPrompt(job);
  const directions: string[] = [];
  for (;;) {
    let turn: SessionTurnResult;
    try {
      const timeoutMs = deadline - Date.now();
      if (timeoutMs <= 0) throw new Error("timed out");
      turn = await runTurn({
        kind: job.kind, model: job.model, prompt, feedAs: workerIdentity(job),
        feedUrl: job.feedUrl, cwd: job.workdir, timeoutMs,
        ...(job.owner === "dispatcher" && job.tree && needsPrivateTree(job.kind) ? { privatePoolTree: job.tree } : {}),
        ...(confineOf(job) ? { confine: confineOf(job)! } : {}),
        extraEnv: { FEED_WORKER: "1", FEED_WORKER_ID: job.id, FEED_WORKER_OWNER: job.owner },
      });
    } catch (e) {
      turn = { ok: false, refused: false, code: null, result: "", error: e instanceof Error ? e.message : String(e), sessionId: null };
    }
    if (job.tree && confineOf(job) === "read-only") {
      const changes = jobChanges(job);
      if (!changes || changes.dirty || changes.commits.length) {
        turn = { ...turn, ok: false, error: "Review changed its private worktree or could not verify it. Inspect the worker before cleanup." };
      }
    } else if (job.tree) snapshotUncommitted(job);
    const done = withStartLock(() => {
      const latest = loadJob(id);
      if (!latest) throw new Error("worker was removed");
      if (latest.status !== "running") return latest;
      writeFileSync(resolve(jobDir(id), "result.md"), `${turn.result.trim()}\n`);
      if (turn.ok && latest.pendingNotes?.length) {
        directions.push(...latest.pendingNotes);
        prompt = [workerPrompt(job), "Previous turn completed. Continue in this workspace. Previous report:", turn.result.slice(-8000),
          "Apply these additional directions in order, then give a combined report:", ...directions].join("\n");
        writeJob({ ...latest, pendingNotes: [] });
        return null;
      }
      const status: WorkerStatus = turn.ok ? "done" : turn.refused ? "refused" : turn.error === "timed out" ? "timeout" : "failed";
      const next = { ...latest, status, finishedAt: new Date().toISOString(), error: turn.ok ? "" : turn.error, sessionId: turn.sessionId };
      writeJob(next);
      return next;
    });
    if (done) return done;
  }
}

/** Safety net: a worker that forgot to commit still leaves its work on the branch. */
function snapshotUncommitted(job: WorkerJob): void {
  if (confineOf(job) === "read-only") return;
  if (!job.tree || !existsSync(job.tree)) return;
  try {
    if (!git(job.tree, ["status", "--porcelain"])) return;
    git(job.tree, ["add", "-A"]);
    const msg = `worker ${job.id}: snapshot of uncommitted changes`;
    try {
      git(job.tree, ["commit", "-q", "--no-verify", "-m", msg]);
    } catch {
      git(job.tree, ["-c", "user.name=agent-feed-worker", "-c", "user.email=worker@agent-feed.invalid", "commit", "-q", "--no-verify", "-m", msg]);
    }
  } catch {
    // leave the tree as is; collect reports it as dirty
  }
}

export interface WaitResult {
  readonly finished: WorkerJob[];
  readonly pending: WorkerJob[];
}

export async function waitForJobs(
  owner: string,
  ids: ReadonlyArray<string>,
  opts: { timeoutMs: number; pollMs?: number; sleep?: (ms: number) => Promise<void> },
): Promise<WaitResult> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pick = (): WorkerJob[] => {
    const all = listJobs(owner);
    if (ids.length) {
      const missing = ids.filter((i) => !all.some((j) => j.id === i));
      if (missing.length) throw new Error(`no worker ${missing.join(", ")} for @${owner}`);
      return all.filter((j) => ids.includes(j.id));
    }
    return all.filter((j) => j.status === "running");
  };
  const watched = pick().map((j) => j.id);
  const deadline = Date.now() + opts.timeoutMs;
  for (;;) {
    const jobs = watched.map((id) => loadJob(id)).filter((j): j is WorkerJob => j !== null).map(reconcile);
    const pending = jobs.filter((j) => !isTerminal(j.status));
    if (!pending.length || Date.now() >= deadline) return { finished: jobs.filter((j) => isTerminal(j.status)), pending };
    await sleep(Math.min(opts.pollMs ?? 1000, Math.max(0, deadline - Date.now())));
  }
}

export interface Changes {
  readonly commits: string[];
  readonly diffstat: string;
  readonly dirty: boolean;
}

export function jobChanges(job: WorkerJob): Changes | null {
  if (!job.repo || !job.branch || !job.base) return null;
  try {
    const commits = git(job.repo, ["log", "--oneline", `${job.base}..${job.branch}`]).split("\n").filter(Boolean);
    const diffstat = git(job.repo, ["diff", "--stat", `${job.base}...${job.branch}`]);
    const dirty = job.tree && existsSync(job.tree) ? git(job.tree, ["status", "--porcelain"]) !== "" : false;
    return { commits, diffstat, dirty };
  } catch {
    return null;
  }
}

export function markCollected(id: string): WorkerJob {
  const job = loadJob(id);
  if (!job) throw new Error(`no worker ${id}`);
  const next = { ...job, collected: true };
  writeJob(next);
  return next;
}

export function stopJob(owner: string, id: string): WorkerJob {
  return withStartLock(() => stopLocked(owner, id));
}

function stopLocked(owner: string, id: string): WorkerJob {
  const job = loadJob(id);
  if (!job || job.owner !== owner) throw new Error(`no worker ${id} for @${owner}`);
  const current = reconcile(job);
  if (isTerminal(current.status)) return current;
  const next: WorkerJob = { ...current, status: "stopped", finishedAt: new Date().toISOString(), error: "stopped by owner" };
  writeJob(next); // before the kill, so the runner sees "stopped" and leaves it alone
  if (current.pid) {
    try {
      process.kill(-current.pid, "SIGTERM"); // runner leads its own process group; this takes the model CLI with it
    } catch {
      try {
        process.kill(current.pid, "SIGTERM");
      } catch {
        // already gone
      }
    }
  }
  settleThenSnapshot(next, current.pid);
  return next;
}

/** The runner was killed before its own snapshot ran, so commit whatever the worker left once its process group is gone. */
function settleThenSnapshot(job: WorkerJob, pid: number | null): void {
  if (!job.tree) return;
  for (let i = 0; i < 25 && pid && (pidAlive(pid) || pidAlive(-pid)); i++) sleepSync(20);
  snapshotUncommitted(job);
}

export interface CleanResult {
  readonly removed: string[];
  readonly skipped: Array<{ id: string; reason: string }>;
  readonly keptBranches: string[];
}

function removeWorktree(job: WorkerJob, force: boolean): string | null {
  if (!job.repo || !job.tree || !existsSync(job.tree)) return null;
  try {
    git(job.repo, ["worktree", "remove", ...(force ? ["--force"] : []), job.tree]);
    return null;
  } catch (e) {
    return (e as { stderr?: string }).stderr?.toString().trim() || "could not remove worktree";
  }
}

/** A primary turn owns only its own jobs. Keep reports and unmerged branches recoverable. */
export function finishPoolTurn(parentId: string, autoCleanup: boolean): void {
  for (const job of listJobs("dispatcher")) {
    if (job.parentId !== parentId) continue;
    if (job.status === "running") stopJob(job.owner, job.id);
    if (!autoCleanup || !job.tree || !job.repo || !job.branch || removeWorktree(job, false)) continue;
    if (gitOk(job.repo, ["merge-base", "--is-ancestor", job.branch, "HEAD"]))
      gitOk(job.repo, ["branch", "-d", job.branch]);
  }
}

/** Remove finished jobs: worktree and job dir always, the branch only when merged into the repo's HEAD (or forced). Running jobs are never touched. */
export function cleanJobs(owner: string, opts: { ids?: ReadonlyArray<string>; all?: boolean; force?: boolean }): CleanResult {
  const removed: string[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];
  const keptBranches: string[] = [];
  const jobs = listJobs(owner).filter((j) => (opts.ids?.length ? opts.ids.includes(j.id) : opts.all ? true : j.collected));
  for (const id of opts.ids ?? []) if (!jobs.some((j) => j.id === id)) skipped.push({ id, reason: "no such worker" });
  for (const job of jobs) {
    if (!isTerminal(job.status)) {
      skipped.push({ id: job.id, reason: "still running; stop it first" });
      continue;
    }
    cleanOne(job, opts.force === true, removed, skipped, keptBranches);
  }
  return { removed, skipped, keptBranches };
}

function cleanOne(job: WorkerJob, force: boolean, removed: string[], skipped: Array<{ id: string; reason: string }>, keptBranches: string[]): void {
  // A stopped worker never ran its own snapshot. Commit its leftovers to the branch first, so the worktree is removable without --force and nothing is lost.
  if (job.status === "stopped") snapshotUncommitted(job);
  const wtErr = removeWorktree(job, force);
  if (wtErr) {
    skipped.push({ id: job.id, reason: `worktree not removed (${wtErr.split("\n")[0]}); use --force to discard it` });
    return;
  }
  if (job.repo && job.branch && gitOk(job.repo, ["rev-parse", "--verify", "-q", job.branch])) {
    const merged = gitOk(job.repo, ["merge-base", "--is-ancestor", job.branch, "HEAD"]);
    if (merged || force) {
      try {
        git(job.repo, ["branch", merged ? "-d" : "-D", job.branch]);
      } catch {
        keptBranches.push(job.branch);
      }
    } else keptBranches.push(job.branch);
  }
  rmSync(jobDir(job.id), { recursive: true, force: true });
  removed.push(job.id);
}

/** Age-based pruning, run on every `work start`. Never forces: dirty worktrees and unmerged branches survive. */
export function pruneExpired(owner: string, maxAgeMs: number, nowMs: number): number {
  if (maxAgeMs <= 0) return 0;
  let n = 0;
  for (const job of listJobs(owner)) {
    if (!isTerminal(job.status) || !job.finishedAt) continue;
    if (nowMs - Date.parse(job.finishedAt) < maxAgeMs) continue;
    const removed: string[] = [];
    cleanOne(job, false, removed, [], []);
    n += removed.length;
  }
  return n;
}

export function describeJob(job: WorkerJob, nowMs = Date.now()): string {
  const end = job.finishedAt ? Date.parse(job.finishedAt) : nowMs;
  const secs = Math.max(0, Math.round((end - Date.parse(job.createdAt)) / 1000));
  const age = secs >= 3600 ? `${Math.floor(secs / 3600)}h${Math.floor((secs % 3600) / 60)}m` : secs >= 60 ? `${Math.floor(secs / 60)}m${secs % 60}s` : `${secs}s`;
  const where = job.branch ? `branch ${job.branch}` : "in place";
  return `${job.id}\t${job.status}\t${job.lane}\t${job.kind}/${job.model || "default"}\t${age}\t${where}\t${job.task.replace(/\s+/g, " ").slice(0, 70)}`;
}

/** Prompt block that tells an owner it can fan out, built from its orchestration config. Empty for agents without one. */
export function orchestrationPrompt(owner: ConfiguredAgent, postId: string, config?: AgentsConfig): string {
  if (!owner.orchestration) return "";
  const orch = effectiveOrchestration(owner.orchestration);
  const cfg: AgentsConfig = config ?? { maxConcurrent: 1, agents: [owner] };
  const lanes: ResolvedLane[] = [];
  for (const name of Object.keys(owner.orchestration.lanes)) {
    try {
      lanes.push(resolveLane(cfg, owner, name));
    } catch {
      // a lane that no longer resolves is simply not offered
    }
  }
  const f = FEED_BIN;
  return [
    `Orchestration: you are the accountable owner of this task. You make sure it lands, but you do not have to write all the code. Fan work out to silent workers and keep the feed quiet: workers never post, and you post the single rollup.`,
    `Lanes (from agents.json):`,
    ...lanes.map((l) => `- ${l.name} → ${l.kind}/${l.model || "default"}${l.agent ? ` (@${l.agent})` : ""}${l.worktree ? ", own git worktree" : ", runs where you point it"}: ${l.description}`),
    `Workflow:`,
    `1. Do small or tightly coupled work yourself. Split larger work into independent, self-contained tasks (a worker sees only its task text and the repo, not this thread).`,
    `2. Start workers: ${f} work start --lane <lane> --parent ${postId} [--cwd <dir>] "<complete task>". Up to ${orch.maxWorkers} at once; each gets its own branch feed-work/<id> unless its lane runs in place.`,
    `3. Wait: ${f} work wait [id...]. It returns after at most 90s with exit code 2 while workers are still running; call it again.`,
    `4. Collect: ${f} work collect <id>. Read each report and merge or cherry-pick the branch yourself, then run the tests on the merged result. You own the outcome, so verify; do not trust a report.`,
    `5. For review, start a worker in the review lane with --cwd pointing at the tree you want reviewed.`,
    `6. Clean up: ${f} work clean (removes collected workers and their worktrees; unmerged branches are kept) or ${f} work stop <id>. Check ${f} work ls any time.`,
    `Workers cannot delegate further and cannot post. Do not start a worker for something you can do in a few minutes yourself.`,
    ...(orch.rules.length ? [`Orchestration rules:`, ...orch.rules.map((r) => `- ${r}`)] : []),
  ].join("\n");
}
