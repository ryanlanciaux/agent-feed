import { execFileSync } from "node:child_process";
import type { AgentsConfig, ConfiguredAgent } from "../src/shared/agents.ts";
import { effectiveDispatcher } from "../src/shared/agents.ts";
import { USER_HANDLE, USER_NAME } from "../src/shared/api.ts";
import type { Routine } from "../src/shared/schedule.ts";
import type { FeedClient } from "./client.ts";
import { resolveAgentCwd } from "./hc.ts";
import { FEED_BIN, projectsDir } from "./herdr.ts";
import { extractMemoryFromExchange, persistDistilledMemory, rollSessionSummary } from "./memory-distill.ts";
import { formatSessionContext, runSessionTurn } from "./session-driver.ts";

export interface RoutineRunnerDeps {
  readonly client: FeedClient;
  readonly getConfig: () => AgentsConfig;
  readonly runTurn?: typeof runSessionTurn;
  readonly log?: (...a: unknown[]) => void;
  readonly timeoutMs?: number;
}

function readGitHead(cwd: string): string | null {
  try {
    return execFileSync("git", ["-C", cwd, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

function resolveRoutineProvider(
  handle: string,
  config: AgentsConfig,
): { kind: ConfiguredAgent["kind"]; model: string; role: string; cwd?: string } {
  const found = config.agents.find((a) => a.handle === handle);
  if (found) {
    return { kind: found.kind, model: found.model, role: found.role, ...(found.cwd ? { cwd: found.cwd } : {}) };
  }
  const d = effectiveDispatcher(config);
  return {
    kind: d.kind,
    model: d.model,
    role: `You are @${handle}, an always-on proactive agent in agent-feed for ${USER_NAME}.`,
  };
}

export function routinePrompt(opts: {
  readonly routine: Routine;
  readonly role: string;
  readonly notes?: string;
  readonly sessionContext?: string;
  readonly gitDiffHint?: string;
}): string {
  const f = FEED_BIN;
  return [
    opts.role.trim(),
    ``,
    `You are running scheduled routine "${opts.routine.name}" (id ${opts.routine.id}) as @${opts.routine.agentHandle} in agent-feed for ${USER_NAME} (@${USER_HANDLE}).`,
    opts.notes?.trim() ? `Your persistent working memory (@${opts.routine.agentHandle}):\n${opts.notes.trim()}` : "",
    opts.sessionContext?.trim() ? opts.sessionContext.trim() : "",
    opts.gitDiffHint ? `Trigger context:\n${opts.gitDiffHint}` : "",
    ``,
    `Routine instruction:`,
    opts.routine.prompt.trim(),
    ``,
    `How to report in the feed:`,
    `- Post one concise top-level update with: ${f} post "<update>"  (or pipe stdin: echo "..." | ${f} post -).`,
    `- For any large analysis, digest, or code change, attach an explainer instead of a wall of text: ${f} explain --title "<short title>" --kind architecture|walkthrough|diff|investigation|plan "<concise TL;DR>".`,
    `- Keep updates scannable. If nothing noteworthy happened, post a brief one-line status or reply clearly.`,
  ]
    .filter((l) => l !== "")
    .join("\n");
}

export class RoutineRunner {
  private readonly deps: RoutineRunnerDeps;
  private readonly running = new Set<string>();
  private readonly runTurn: typeof runSessionTurn;
  private readonly log: (...a: unknown[]) => void;

  constructor(deps: RoutineRunnerDeps) {
    this.deps = deps;
    this.runTurn = deps.runTurn ?? runSessionTurn;
    this.log = deps.log ?? (() => {});
  }

  /** Run all due scheduled routines and check git_push watchers. */
  async tick(): Promise<void> {
    const due = await this.deps.client.dueRoutines().catch(() => []);
    for (const r of due) {
      if (this.running.has(r.id)) continue;
      await this.execute(r);
    }

    const watchers = await this.deps.client.gitWatcherRoutines().catch(() => []);
    const catalog = watchers.length ? await this.deps.client.catalog().catch(() => []) : [];
    for (const w of watchers) {
      if (this.running.has(w.id)) continue;
      const targetPath = w.cwd
        ? (() => {
            try {
              return resolveAgentCwd(w.cwd);
            } catch {
              return null;
            }
          })()
        : catalog.find((p) => p.name.toLowerCase() === w.scheduleExpr.trim().toLowerCase() || p.aliases.includes(w.scheduleExpr.trim().toLowerCase()))?.path ?? null;
      if (!targetPath) continue;
      const head = readGitHead(targetPath);
      if (!head) continue;
      if (!w.lastGitHead) {
        // Seed initial HEAD without firing spuriously on first startup.
        await this.deps.client.setRoutineGitHead(w.id, head).catch(() => {});
        continue;
      }
      if (head !== w.lastGitHead) {
        await this.execute(w, { gitHead: head, gitDiffHint: `Repo at ${targetPath} moved from ${w.lastGitHead.slice(0, 8)} to ${head.slice(0, 8)}.`, cwdOverride: targetPath });
      }
    }
  }

  /** Trigger a specific routine immediately (e.g. from UI "Run now" or CLI). */
  async runById(id: string): Promise<void> {
    if (this.running.has(id)) return;
    const found = await this.deps.client.routine(id).catch(() => null);
    if (!found) return;
    await this.execute(found.routine);
  }

  async execute(
    routine: Routine,
    opts: { gitHead?: string; gitDiffHint?: string; cwdOverride?: string } = {},
  ): Promise<void> {
    if (this.running.has(routine.id)) return;
    this.running.add(routine.id);
    const startedAt = new Date().toISOString();
    let runId: string | null = null;
    try {
      const started = await this.deps.client.startRoutineRun(routine.id);
      runId = started.id;
      const config = this.deps.getConfig();
      const provider = resolveRoutineProvider(routine.agentHandle, config);
      let cwd = projectsDir();
      try {
        cwd = resolveAgentCwd(opts.cwdOverride ?? routine.cwd ?? provider.cwd);
      } catch {
        // fall back to projectsDir
      }

      await this.deps.client.patchAuthor(routine.agentHandle, { status: "working" }).catch(() => {});
      const detail = await this.deps.client
        .resolveSession({
          handle: routine.agentHandle,
          scope: "agent",
          scopeKey: "main",
          provider: provider.kind,
          model: provider.model.trim(),
        })
        .catch(() => null);
      const note = await this.deps.client.note(routine.agentHandle).catch(() => null);

      const prompt = routinePrompt({
        routine,
        role: provider.role,
        ...(note?.notes ? { notes: note.notes } : {}),
        ...(detail ? { sessionContext: formatSessionContext(detail.session, detail.turns, 6) } : {}),
        ...(opts.gitDiffHint ? { gitDiffHint: opts.gitDiffHint } : {}),
      });

      const res = await this.runTurn({
        kind: provider.kind,
        model: provider.model,
        prompt,
        feedAs: routine.agentHandle,
        feedUrl: this.deps.client.base,
        cwd,
        resumeId: detail?.session.externalSessionId ?? null,
        timeoutMs: this.deps.timeoutMs ?? 10 * 60_000,
      });

      const prof = await this.deps.client.profile(routine.agentHandle).catch(() => null);
      const posted = (prof?.posts ?? []).filter((p) => p.createdAt >= startedAt && p.parentId === null);
      let postId: string | null = posted[0]?.id ?? null;
      let summary = posted[0]?.body ?? "";
      if (!postId && !res.refused && res.ok && res.result.trim()) {
        const created = await this.deps.client.createPost(res.result.trim(), { as: routine.agentHandle }).catch(() => null);
        postId = created?.id ?? null;
        summary = res.result.trim();
      }

      if (detail) {
        const distilled = extractMemoryFromExchange({
          userText: `[Routine: ${routine.name}] ${routine.prompt}`,
          assistantText: summary || res.result,
        });
        await this.deps.client
          .updateSession(detail.session.id, {
            ...(res.sessionId !== undefined ? { externalSessionId: res.sessionId } : {}),
            summary: rollSessionSummary(detail.session.summary, distilled.summaryLine),
            ...(postId ? { lastPostId: postId } : {}),
            turns: [
              { role: "system", content: `Routine "${routine.name}" ran`, postId },
              ...(summary ? [{ role: "assistant" as const, content: summary, postId }] : []),
            ],
          })
          .catch(() => {});
        await persistDistilledMemory(this.deps.client, routine.agentHandle, distilled);
      }

      await this.deps.client.finishRoutineRun(routine.id, runId, {
        ok: res.ok && !res.refused,
        postId,
        summary: summary.slice(0, 400),
        error: res.ok && !res.refused ? null : (res.error || `exit ${res.code}`),
        ...(opts.gitHead ? { gitHead: opts.gitHead } : {}),
      });
      this.log(`routine "${routine.name}" (@${routine.agentHandle}) ${res.ok ? "ok" : "failed"}${postId ? ` -> post ${postId}` : ""}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.log(`routine "${routine.name}" error:`, msg);
      if (runId) {
        await this.deps.client
          .finishRoutineRun(routine.id, runId, { ok: false, error: msg })
          .catch(() => {});
      }
    } finally {
      await this.deps.client.patchAuthor(routine.agentHandle, { status: "idle" }).catch(() => {});
      this.running.delete(routine.id);
    }
  }
}
