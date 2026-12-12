import { dispatcherStatus } from "../dispatcher/health.ts";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { stateDir, loadOwned } from "../dispatcher/herdr.ts";
import { loadPlans } from "../dispatcher/plans.ts";
import { listJobs } from "../dispatcher/workers.ts";
import { pausedHandle, type Target } from "../src/shared/controls.ts";
import type { Activity } from "../src/shared/activity.ts";
import type { FeedDb } from "./db.ts";

function dispatching(): { inflight: string[]; turns: string[]; deadlines?: Record<string, number>; pid?: number } {
  try {
    const state = JSON.parse(readFileSync(resolve(stateDir(), "dispatcher-state.json"), "utf8"));
    if (state.pid && dispatcherStatus() === "offline") return { inflight: [], turns: [] };
    return { deadlines: state.deadlines, inflight: Array.isArray(state.inflight) ? state.inflight : [],
      turns: Array.isArray(state.turns) ? state.turns : [], pid: state.pid };
  } catch {
    return { inflight: [], turns: [] };
  }
}

export function activity(db: FeedDb, terminals?: ReadonlyMap<string, boolean>) {
  const { inflight, turns, deadlines, pid } = dispatching();
  const workers = listJobs().filter(job => job.parentId);
  const plans = loadPlans();
  const agents = Object.values(loadOwned()).filter(agent =>
    agent.runtime === "session" ? agent.sessionBusy :
    agent.runtime === "t3" ? agent.t3RunId && !agent.waitingNotified :
    (agent.workspaceId === "hc" ? terminals?.get(agent.name) : undefined) ?? db.authorByHandle(agent.name)?.status === "working");
  const roots = db.activityRoots([
    ...inflight,
    ...workers.filter(w => w.status === "running").map(w => w.parentId!),
    ...plans.filter(p => p.status === "running").map(p => p.postId),
    ...agents.map(a => a.parentId),
  ]);
  const threads = new Map(roots.map(post => [post.id, [post]]));
  for (const post of db.activityPosts([...threads.keys()])) threads.get(post.rootId)?.push(post);

  return roots.map(post => {
    const thread = threads.get(post.id)!;
    const latest = thread.at(-1)!;
    const ids = new Set(thread.map(p => p.id));
    const users = thread.filter(p => p.author.kind === "user");
    const answered = new Set(users.map(p => p.parentId));
    const question = thread.find(p => p.author.kind === "agent" && p.attention && !answered.has(p.id));
    const lastRequest = users.at(-1);
    const jobs = workers.filter(w => ids.has(w.parentId!));
    const running = jobs.find(w => w.status === "running");
    const agent = agents.find(a => ids.has(a.parentId));
    const plan = plans.findLast(p => ids.has(p.postId) && (p.status === "running" || p.postId === lastRequest?.id));
    // An interim reply must not hide a dispatcher turn that is still running.
    const dispatch = inflight.some(id => ids.has(id));
    const active = Boolean(dispatch || agent || running || (plan?.status === "running" && (!plan.held || plan.steps.some(s => s.status === "running"))));
    const paused = latest.author.handle === "dispatcher" && pausedHandle(latest.body);
    const controls: Target[] = [];
    if (paused) controls.push({ parentId: latest.id, handle: paused, kind: "paused" });
    if (plan?.status === "running") controls.push({ parentId: plan.planPostId, handle: "dispatcher", kind: plan.held ? "held" : "plan" });
    for (const rec of agents.filter(a => ids.has(a.parentId))) {
      if (rec.runtime === "session" && (rec.planId || rec.sessionPid !== pid)) continue;
      if (rec.workspaceId !== "hc" && rec.runtime !== "t3" && rec.runtime !== "session") continue;
      controls.push({ parentId: rec.parentId, handle: rec.name,
        kind: rec.planId || rec.runtime === "t3" ? "message" : rec.runtime === "session" ? "turn" : "terminal" });
    }
    for (const id of turns) if (ids.has(id) && inflight.includes(id)) {
      controls.push({ parentId: id, handle: "dispatcher", kind: "turn" });
    }
    const request = thread.findLast(p => p.author.kind === "user" && inflight.includes(p.id)) ?? lastRequest;
    const owner = paused || (running?.owner ?? (plan || dispatch ? "dispatcher" : agent?.name) ?? jobs.at(-1)?.owner ??
      (latest.author.kind === "agent" ? latest.author.handle : null));
    const failed = jobs.findLast(w => ["failed", "timeout", "refused"].includes(w.status) &&
      !w.collected && (w.finishedAt ?? w.createdAt) > latest.createdAt);
    // A step's --final only finishes that step. The plan owns the overall result.
    const status: Activity["status"] =
      question ? question.attention === "failed" ? "Failed" : "Needs you" :
      active ? "Working" :
      paused || plan?.held ? "Paused" :
      latest.author.handle === "dispatcher" && latest.body.startsWith("Stopped @") ? "Stopped" :
      plan?.status === "failed" || failed ? "Failed" :
      plan?.status === "done" || latest.final ? "Completed" :
      latest.author.kind === "user" ? "Queued" :
      thread.length === 1 ? "Post" : "Updated";
    const preview = question ?? (latest !== post ? latest : null);
    const deadline = request && deadlines?.[request.id];
    const minutes = deadline ? Math.ceil((deadline - Date.now()) / 60_000) : undefined;
    const activity: Activity = {
      ...(dispatch && minutes !== undefined && minutes <= 5 ? { minutesLeft: Math.max(0, minutes) } : {}),
      status, owner, running: active, controls,
      stalled: active && Date.now() - Date.parse(latest.createdAt) > 15 * 60_000,
      ...(active && request ? { request: request.body.slice(0, 240) } : {}),
      following: users.length > 0, count: thread.length - 1,
      updatedAt: latest.createdAt,
      preview: preview && { id: preview.id, handle: preview.author.handle, body: question ? preview.body : preview.body.slice(0, 360), ...(preview.choices ? { choices: preview.choices } : {}) },
      workers: jobs.map(({ id, lane, owner, status, kind, model, assignment }) => ({ id, lane, owner, status, ...(assignment ? { assignment, kind, model, entry: lane } : {}) })),
      steps: plan?.steps.map(({ index, handle, status }) => ({ index, handle, status })) ?? [],
    };
    return { post, activity, latestId: latest.id };
  }).sort((a, b) => b.latestId.localeCompare(a.latestId));
}

// Runtime records are atomically replaced on disk outside the API process.
export function runtimeVersion() {
  const dir = stateDir();
  const stamp = (path: string) => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  try {
    const workers = resolve(dir, "workers");
    return JSON.stringify([dispatcherStatus(dir), stamp(resolve(dir, "dispatcher-state.json")), stamp(resolve(dir, "owned-agents.json")), stamp(resolve(dir, "plans")),
      ...(stamp(workers) ? readdirSync(workers).map(id => [id, stamp(resolve(workers, id, "job.json"))]) : [])]);
  } catch {
    return "";
  }
}
