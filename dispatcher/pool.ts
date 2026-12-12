import { needsPrivateTree, effectivePool, effectiveDispatcher, WORKER_HARD_CAP, type AgentsConfig } from "../src/shared/agents.ts";
import type { PoolStatus } from "../src/shared/pool.ts";
import type { WorkerJob } from "./workers.ts";
import { FEED_BIN } from "./herdr.ts";

export function poolStatus(config: AgentsConfig, workers: readonly WorkerJob[]): PoolStatus {
  const primary = effectiveDispatcher(config);
  const pool = effectivePool(config, primary);
  const active = workers.filter(j => j.status === "running");
  const jobs = active.filter(j => j.owner === "dispatcher").map(j => ({
    id: j.id, assignment: j.assignment || "Worker", parentId: j.parentId ?? "",
    kind: j.kind, model: j.model, entry: j.lane, status: j.status,
  }));
  const free = Math.max(0, Math.min(WORKER_HARD_CAP - active.length, pool.maxWorkers - jobs.length));
  const entries = pool.entries.map(entry => {
    const busy = jobs.filter(j => j.entry === entry.id).length;
    const allowed = pool.mode !== "solo" && entry.enabled &&
      (pool.allowMixed || (entry.kind === primary.kind && entry.model === primary.model));
    return { ...entry, busy, available: allowed ? Math.max(0, Math.min(entry.capacity - busy, free)) : 0 };
  });
  return {
    primary: { kind: primary.kind, model: primary.model }, pool, entries, running: jobs.length, jobs,
    slots: Math.min(free, entries.reduce((n, e) => n + e.available, 0)),
  };
}

const modes = {
  auto: "Delegate when independent work or another perspective materially helps.",
  prefer: "Prefer parallel work when there are independent pieces.",
  max: "Maximize useful parallel work within the available slots.",
  solo: "Work alone.",
};

export function poolPrompt(config: AgentsConfig, postId: string, workers: readonly WorkerJob[]): string {
  const { pool, entries, slots } = poolStatus(config, workers);
  if (pool.mode === "solo") return "Solo mode. Work alone. Do not launch agents or workers.";
  const f = FEED_BIN;
  return [
    "You are the primary. Own the result and give one verified answer. Only use feed work for delegation on ordinary posts.",
    modes[pool.mode],
    "Honor the user's intent over the default. 'Work with other agents' or 'parallelize as much as possible' means start as many useful independent assignments as fit now. Keep the critical path yourself. Never manufacture work, overlap edits or parallelize dependent steps. 'Do it yourself' means stay solo.",
    "A second opinion means one independent read-only check. For a requested model like Claude, choose a matching available entry. If unavailable, disclose that. Never silently substitute another model or bypass limits.",
    pool.review === "always" ? "Get independent read-only review of changes before reporting success when possible." :
      pool.review === "off" ? "Skip unsolicited review." : "Use independent review for risky changes.",
    `Pool has ${slots} free slots, maximum ${pool.maxWorkers}. Refresh via ${f} pool. Entries (id, harness/model, available):`,
    ...entries.map(e => `${e.id} ${e.kind}/${e.model || "default"} ${e.available}${needsPrivateTree(e.kind) ? " (private Git HEAD only, including reviews)" : ""}`),
    `${f} work start --parent ${postId} --lane <id> --title "<short public assignment>" --cwd <project path> [--read-only] "<complete brief>"`,
    "Start all independent jobs before waiting. Workers are silent and see only the brief. Use --read-only for investigations and reviews. Grok and agy (including Gemini Neon) only see committed HEAD in a private worktree, even for reviews. For dirty changes use Codex or Claude, or provide relevant excerpts in the brief. Never claim unseen edits were reviewed. Edits use private Git worktrees from HEAD, missing local changes. Keep edits that depend on dirty files yourself.",
    `Inspect with ${f} work ls. Queue a direction with ${f} work steer <id> "<follow-up>" or cancel with ${f} work stop <id>. Use ${f} work wait <ids> repeatedly on exit 2. Then ${f} work collect <id> for every report. Resolve disagreements, integrate intended changes from feed-work/<id> and verify the combined result. Never push. Stop unused workers before replying.`,
    pool.autoCleanup ? "Clean worktrees are removed automatically on exit. Unmerged work stays on its branch." : `Leave worktrees for manual cleanup with ${f} work clean <ids>.`,
  ].join("\n");
}
