import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AgentsConfig } from "../src/shared/agents.ts";
import { USER_NAME } from "../src/shared/api.ts";
import { formatPlan, type PlanStep } from "../src/shared/plan.ts";
import type { FeedClient } from "./client.ts";
import { formatThread } from "./client.ts";
import { stateDir } from "./herdr.ts";

export type StepStatus = "pending" | "running" | "done" | "failed" | "skipped";

export interface PlanStepState extends PlanStep {
  status: StepStatus;
  runtime?: "session" | "t3" | "hc";
  cwd?: string;
  t3ThreadId?: string;
  t3Url?: string;
  startedAt?: string;
  finishedAt?: string;
  /** The agent's final words for this step (its last feed reply, else T3's last assistant message). */
  result?: string;
  /** Working-tree diff of the step's cwd when it finished, size-capped. */
  diff?: string;
  error?: string;
}

export interface PlanState {
  id: string;
  /** the user's post that asked for the work. */
  postId: string;
  /** @dispatcher's "Plan:" reply; agents and step lines reply under it. */
  planPostId: string;
  createdAt: string;
  status: "running" | "done" | "failed";
  held?: boolean;
  source: "parser" | "dispatcher";
  /** Matched project for the post, if any: steps start there. */
  projectPath?: string | null;
  steps: PlanStepState[];
}

export const DIFF_MAX_CHARS = 12_000;
export const RESULT_MAX_CHARS = 6_000;

const plansDir = () => resolve(stateDir(), "plans");

export function savePlan(p: PlanState): void {
  const dir = plansDir();
  mkdirSync(dir, { recursive: true });
  const path = resolve(dir, `${p.id}.json`);
  writeFileSync(`${path}.${process.pid}.tmp`, JSON.stringify(p, null, 2));
  renameSync(`${path}.${process.pid}.tmp`, path);
}

export function loadPlan(id: string): PlanState | null {
  try {
    return JSON.parse(readFileSync(resolve(plansDir(), `${id}.json`), "utf8")) as PlanState;
  } catch {
    return null;
  }
}

export function loadPlans(): PlanState[] {
  const dir = plansDir();
  if (!existsSync(dir)) return [];
  const out: PlanState[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    const p = loadPlan(f.slice(0, -5));
    if (p) out.push(p);
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Posts the plan as @dispatcher under `parentId` and persists it. The dispatcher's tick starts the steps. */
export async function createPlan(
  client: FeedClient,
  opts: { postId: string; parentId?: string; steps: ReadonlyArray<PlanStep>; source: PlanState["source"]; projectPath?: string | null; intro?: string },
): Promise<PlanState> {
  const text = `${opts.intro ? `${opts.intro}\n\n` : ""}${formatPlan(opts.steps)}`.trim();
  const post = await client.createPost(text, { as: "dispatcher", parentId: opts.parentId ?? opts.postId });
  const plan: PlanState = {
    id: `plan-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    postId: opts.postId,
    planPostId: post.id,
    createdAt: new Date().toISOString(),
    status: "running",
    source: opts.source,
    projectPath: opts.projectPath ?? null,
    steps: opts.steps.map((s) => ({ ...s, dependsOn: [...s.dependsOn], status: "pending" as const })),
  };
  savePlan(plan);
  return plan;
}

/** `git diff HEAD` plus new untracked files of a repo, capped. Empty string outside a git repo. */
export function workingDiff(cwd: string, max = DIFF_MAX_CHARS): string {
  const git = (args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
  try {
    if (git(["rev-parse", "--is-inside-work-tree"]).trim() !== "true") return "";
  } catch {
    return "";
  }
  let out = "";
  try {
    out = git(["diff", "HEAD"]);
  } catch {
    try {
      out = git(["diff"]);
    } catch {}
  }
  try {
    const untracked = git(["ls-files", "--others", "--exclude-standard"]).split("\n").filter(Boolean).slice(0, 20);
    for (const f of untracked) {
      if (out.length > max) break;
      try {
        out += execFileSync("git", ["-C", cwd, "diff", "--no-index", "--", "/dev/null", f], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      } catch (e) {
        // git diff --no-index exits 1 when the files differ, which is always here.
        const stdout = (e as { stdout?: unknown }).stdout;
        if (typeof stdout === "string") out += stdout;
      }
    }
  } catch {}
  return out.length > max ? `${out.slice(0, max)}\n… (diff truncated at ${max} chars)` : out;
}

/** The task text for a step: its instruction, plus each finished dependency's result and diff. */
export function stepTask(plan: PlanState, step: PlanStepState): string {
  const n = plan.steps.length;
  const parts = [`You are step ${step.index} of ${n} in a plan ${USER_NAME} asked for (post ${plan.postId}). Your part:`, step.instruction];
  for (const d of step.dependsOn) {
    const dep = plan.steps.find((s) => s.index === d);
    if (!dep) continue;
    const result = (dep.result ?? "").trim();
    parts.push(
      ``,
      `Step ${dep.index} (@${dep.handle}: ${dep.instruction}) ${dep.status === "done" ? "finished" : dep.status}.`,
      `Its final reply:`,
      result ? (result.length > RESULT_MAX_CHARS ? `${result.slice(0, RESULT_MAX_CHARS)}…` : result) : "(no reply text)",
    );
    if (dep.cwd) parts.push(`It worked in ${dep.cwd}.`);
    if (dep.diff?.trim()) parts.push(`Diff of that working tree when it finished (git diff HEAD plus new files):`, "```diff", dep.diff.trimEnd(), "```");
    else if (dep.cwd) parts.push(`(No uncommitted diff in ${dep.cwd} when it finished.)`);
  }
  parts.push(``, `Reply under post ${plan.planPostId}. When your step is complete, mark your last reply --final.`);
  return parts.join("\n");
}

export interface PlanDeps {
  readonly client: FeedClient;
  readonly getConfig: () => AgentsConfig;
  /** Starts one step; returns the runtime it ended up on, or throws with a reason. */
  readonly startStep: (plan: PlanState, step: PlanStepState, task: string, threadText: string) => Promise<{ runtime: "session" | "t3" | "hc"; cwd: string; t3ThreadId?: string; t3Url?: string }>;
  /** Steps in flight across both runtimes (plan steps and other agents). */
  readonly liveCount: () => number;
  /** Whether this agent is already busy with something (then its step waits). */
  readonly isBusy: (handle: string) => boolean;
  readonly diff?: (cwd: string) => string;
  readonly log?: (...a: unknown[]) => void;
}

const dur = (a?: string, b?: string) => {
  if (!a || !b) return "";
  const s = Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 1000));
  return s >= 90 ? ` in ${Math.round(s / 60)}m` : ` in ${s}s`;
};

export class PlanRunner {
  private readonly d: PlanDeps;
  private ticking = false;
  constructor(deps: PlanDeps) {
    this.d = deps;
  }

  private log(...a: unknown[]): void {
    (this.d.log ?? (() => {}))(...a);
  }

  /** Start every ready step that fits under maxConcurrent; finish plans whose steps are all settled. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      for (const plan of loadPlans()) {
        if (plan.status !== "running") continue;
        await this.advance(plan);
      }
    } finally {
      this.ticking = false;
    }
  }

  private async advance(plan: PlanState): Promise<void> {
    const max = this.d.getConfig().maxConcurrent;
    for (const step of plan.steps) {
      if (plan.held || step.status !== "pending") continue;
      const deps = step.dependsOn.map((i) => plan.steps.find((s) => s.index === i)!).filter(Boolean);
      const blocked = deps.find((s) => s.status === "failed" || s.status === "skipped");
      if (blocked) {
        step.status = "skipped";
        step.finishedAt = new Date().toISOString();
        step.error = `step ${blocked.index} ${blocked.status}`;
        savePlan(plan);
        await this.post(plan, `Step ${step.index}/${plan.steps.length} @${step.handle} skipped: step ${blocked.index} ${blocked.status}.`);
        continue;
      }
      if (!deps.every((s) => s.status === "done")) continue;
      if (this.d.isBusy(step.handle)) continue;
      if (this.d.liveCount() >= max) break;
      await this.start(plan, step);
    }
    if (plan.steps.every((s) => s.status === "done" || s.status === "failed" || s.status === "skipped")) {
      plan.status = plan.steps.every((s) => s.status === "done") ? "done" : "failed";
      savePlan(plan);
      const summary = plan.steps.map((s) => `${s.index}. @${s.handle} ${s.status}${dur(s.startedAt, s.finishedAt)}${s.result ? " · " + s.result.split("\n")[0]!.slice(0, 140) : ""}`).join("\n");
      const details = plan.steps.flatMap(s => (s.result ?? "").split("\n")
        .filter(line => /^(checks|review|tests|verification)\s*[:—–-]/i.test(line)).map(line => line.slice(0, 220)));
      await this.post(plan, [`Plan ${plan.status === "done" ? "finished" : "ended with problems"}:`, summary,
        ...new Set(details)].join("\n").slice(0, 18000));
      this.log(`plan ${plan.id} ${plan.status}`);
    }
  }

  private async start(plan: PlanState, step: PlanStepState): Promise<void> {
    step.status = "running";
    step.startedAt = new Date().toISOString();
    savePlan(plan);
    try {
      const thread = await this.d.client.thread(plan.postId);
      const task = stepTask(plan, step);
      const r = await this.d.startStep(plan, step, task, formatThread(thread, plan.planPostId));
      Object.assign(step, { runtime: r.runtime, cwd: r.cwd, ...(r.t3ThreadId ? { t3ThreadId: r.t3ThreadId } : {}), ...(r.t3Url ? { t3Url: r.t3Url } : {}) });
      savePlan(plan);
      this.log(`plan ${plan.id} step ${step.index} @${step.handle} started on ${r.runtime}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      step.status = "failed";
      step.error = msg;
      step.finishedAt = new Date().toISOString();
      savePlan(plan);
      await this.post(plan, `Step ${step.index}/${plan.steps.length} @${step.handle} could not start: ${msg.slice(0, 300)}`);
      this.log(`plan ${plan.id} step ${step.index} failed to start: ${msg}`);
    }
  }

  /** Called when a step's agent finished its run (T3 terminal status, hc final post, or the agent went away). */
  async finishStep(planId: string, stepIndex: number, outcome: { ok: boolean; result: string; error?: string }): Promise<void> {
    const plan = loadPlan(planId);
    const step = plan?.steps.find((s) => s.index === stepIndex);
    if (!plan || !step || step.status !== "running") return;
    step.status = outcome.ok ? "done" : "failed";
    step.finishedAt = new Date().toISOString();
    step.result = outcome.result;
    if (outcome.error) step.error = outcome.error;
    if (step.cwd) step.diff = (this.d.diff ?? workingDiff)(step.cwd);
    savePlan(plan);
    const tail = outcome.ok ? "" : `: ${(outcome.error ?? "failed").slice(0, 200)}`;
    await this.post(plan, `Step ${step.index}/${plan.steps.length} @${step.handle} ${outcome.ok ? "finished" : "failed"}${dur(step.startedAt, step.finishedAt)}${tail}.`);
    this.log(`plan ${plan.id} step ${step.index} ${step.status}`);
    await this.tick();
  }

  private async post(plan: PlanState, text: string): Promise<void> {
    await this.d.client.createPost(text, { as: "dispatcher", parentId: plan.planPostId, ...(plan.status === "failed" ? { attention: "failed" as const } : plan.status === "done" ? { final: true } : {}) }).catch((e: Error) => this.log(`plan post failed: ${e.message}`));
  }
}
