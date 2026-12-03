import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { AgentsConfig, ConfiguredAgent } from "../src/shared/agents.ts";
import { decideConfiguredRoute, formatAgentCatalog } from "../src/shared/agents.ts";
import { formatProjectCatalog, formatRecallForPrompt, matchProject, type ProjectCatalogEntry, type RecallHit } from "../src/shared/ontology.ts";
import type { FeedEvent } from "../src/shared/api.ts";
import { USER_HANDLE, USER_NAME } from "../src/shared/api.ts";
import { runClaude, type ClaudeRun } from "./claude.ts";
import { FeedClient, formatThread, type FeedPost } from "./client.ts";
import { loadAgentsConfig } from "./config.ts";
import { agentStatus, closeOwned, FEED_BIN, herdr, loadOwned, stateDir, updateOwned, type OwnedAgent } from "./herdr.ts";
import { closeConfigured, liveHandles } from "./launch.ts";
import { configuredPrompt } from "./launch.ts";
import { assertProjectsCwd, hcSend } from "./hc.ts";
import { createPlan, PlanRunner, type PlanState, type PlanStepState } from "./plans.ts";
import { isBusy, launchAgent, liveStepCount, runtimeOf, runtimes, type Runtimes } from "./runtime.ts";
import { finalAssistantText, phaseOf, T3Error } from "./t3.ts";
import type { PlanStep } from "../src/shared/plan.ts";

export type Route = { kind: "forward"; agent: OwnedAgent } | { kind: "dispatch" };

/** the user's reply to a live, dispatcher-owned sub-agent goes to that agent; everything else goes to the Opus dispatcher. */
export function decideRoute(parent: FeedPost | null, owned: Record<string, OwnedAgent>, parentAgentLive: boolean): Route {
  if (parent && parent.author.kind === "agent") {
    const agent = owned[parent.author.handle];
    if (agent && parentAgentLive) return { kind: "forward", agent };
  }
  return { kind: "dispatch" };
}

export function dispatcherPrompt(
  post: FeedPost,
  threadText: string,
  config?: AgentsConfig,
  memory?: { catalog?: ReadonlyArray<ProjectCatalogEntry>; recall?: ReadonlyArray<RecallHit>; project?: ProjectCatalogEntry | null },
  planHint?: ReadonlyArray<string>,
): string {
  const f = FEED_BIN;
  const catalog = config ? formatAgentCatalog(config) : "(agent catalog unavailable)";
  const projects = memory?.catalog?.length ? formatProjectCatalog(memory.catalog) : "";
  const recalled = memory?.recall?.length ? formatRecallForPrompt(memory.recall) : "";
  const cwdHint = memory?.project ? `Matched project for this post: ${memory.project.name} at ${memory.project.path}. If you spawn, that agent will start in that repo.` : "";
  return [
    `You are @dispatcher, the Opus dispatcher for agent-feed, a Twitter-like feed where ${USER_NAME} (@${USER_HANDLE}) talks with agents.`,
    `${USER_NAME} just posted [${post.id}]. Handle it and reply in the thread.`,
    ``,
    `Configured agents you may route to (prefer feed spawn --agent <handle> over inventing a model):`,
    catalog,
    projects ? `${USER_NAME}'s projects (name, path, last commit, one-line):\n${projects}` : "",
    recalled ? `Related memory (search over posts and entities; may be incomplete):\n${recalled}` : "",
    cwdHint,
    ``,
    `Thread (▶ marks ${USER_NAME}'s new post):`,
    threadText,
    ``,
    `How to act:`,
    `- Reply exactly once with: ${f} reply ${post.id} "<text>"   (your identity is preset; for long text: echo "..." | ${f} reply ${post.id} -). It prints your reply's id.`,
    `- Write like a reply on X: short, direct, friendly. Markdown is fine.`,
    `- Answer quick questions yourself. Use the project catalog and recalled memory when relevant.`,
    `- Look up more with: ${f} recall "<query>". Record a durable fact or decision with: ${f} remember --type fact|decision --name "<short name>" "<summary>" [--link about:project:name]. Only remember things that should persist. Do not remember greetings or one-off tasks.`,
    `- For longer work, first post your reply saying which agent you are spawning, then:`,
    `    ${f} spawn --agent <handle> --parent <your reply id> "<clear, self-contained task>"`,
    `  Only use enabled, routable agents from the catalog. The sub-agent posts progress and results as nested replies.`,
    `  If feed spawn fails, post one follow-up reply under your reply that says so (with the error) instead of leaving ${USER_NAME} waiting.`,
    `- When spawned work finishes a visible feature, tell the agent to post a short honest reel (feed reel; skills/record-reel).`,
    `- Do not create top-level posts.`,
    planHint?.length
      ? [
          ``,
          `${USER_NAME} tagged several agents (${planHint.map((h) => `@${h}`).join(", ")}) but the order of their work is unclear. Decide the plan yourself and submit it instead of spawning:`,
          `    ${f} plan --parent ${post.id} '{"steps":[{"handle":"<agent>","instruction":"<self-contained task>"},{"handle":"<agent>","instruction":"...","dependsOn":[1]}]}'`,
          `  dependsOn lists earlier step numbers (1-based) a step must wait for; leave it out for steps that can run in parallel. A step that reviews, tests or builds on another step's output depends on it.`,
          `  The plan command posts the plan in the thread for you and the agents start automatically, so do not also reply with feed reply unless something is wrong.`,
        ].join("\n")
      : "",
  ]
    .filter((l) => l !== "")
    .join("\n");
}

interface State {
  since: string;
  handled: string[];
  inflight?: string[];
}

const MAX_HANDLED = 5000;

export interface DispatcherOpts {
  client: FeedClient;
  dry?: boolean;
  concurrency?: number;
  idleTtlMs?: number;
  runTimeoutMs?: number;
  log?: (...a: unknown[]) => void;
  getConfig?: () => AgentsConfig;
  runtimes?: Runtimes;
}

export class Dispatcher {
  readonly client: FeedClient;
  readonly dry: boolean;
  private readonly concurrency: number;
  private readonly idleTtlMs: number;
  private readonly runTimeoutMs: number;
  private readonly log: (...a: unknown[]) => void;
  private state: State;
  private readonly queue: FeedPost[] = [];
  private active = 0;
  private readonly reaping = new Set<string>();
  private idleWaiters: Array<() => void> = [];

  private readonly getConfig: () => AgentsConfig;
  private readonly rts: Runtimes;
  readonly plans: PlanRunner;
  private chain: Promise<void> = Promise.resolve();

  constructor(o: DispatcherOpts) {
    this.client = o.client;
    this.dry = o.dry ?? false;
    this.getConfig = o.getConfig ?? (() => loadAgentsConfig());
    const finite = (n: number | undefined, d: number) => (n !== undefined && Number.isFinite(n) ? n : d);
    this.concurrency = Math.max(1, Math.min(2, finite(o.concurrency, 1)));
    this.idleTtlMs = finite(o.idleTtlMs, 30 * 60_000);
    this.runTimeoutMs = o.runTimeoutMs ?? 10 * 60_000;
    this.log = o.log ?? ((...a) => console.log(new Date().toISOString(), "[dispatcher]", ...a));
    this.state = this.loadState();
    this.rts = o.runtimes ?? runtimes();
    this.plans = new PlanRunner({
      client: this.client,
      getConfig: this.getConfig,
      liveCount: () => liveStepCount(),
      isBusy: (handle) => {
        const rec = loadOwned()[handle];
        return Boolean(rec && (isBusy(rec) || (runtimeOf(rec) === "hc" && rec.planId)));
      },
      startStep: (plan, step, task, threadText) => this.startPlanStep(plan, step, task, threadText),
      log: this.log,
    });
  }

  /** Runs plan and watcher work one at a time so plan files are never written by two tasks at once. */
  serial(fn: () => Promise<void>): Promise<void> {
    const next = this.chain.then(fn).catch((e: unknown) => this.log("serial task error:", e instanceof Error ? e.message : e));
    this.chain = next;
    return next;
  }

  /** One pulse of background work: watch T3 runs, then advance plans. */
  pulse(): Promise<void> {
    return this.serial(async () => {
      await this.watchT3();
      await this.plans.tick();
    });
  }

  private statePath(): string {
    return resolve(stateDir(), "dispatcher-state.json");
  }

  private loadState(): State {
    try {
      const s = JSON.parse(readFileSync(this.statePath(), "utf8")) as State;
      if (typeof s.since === "string" && Array.isArray(s.handled)) return s;
    } catch {}
    const s = { since: new Date().toISOString(), handled: [] };
    this.saveState(s);
    return s;
  }

  private saveState(s: State = this.state): void {
    const p = this.statePath();
    mkdirSync(dirname(p), { recursive: true });
    if (s.handled.length > MAX_HANDLED) s.handled = s.handled.slice(-MAX_HANDLED);
    writeFileSync(`${p}.tmp`, JSON.stringify(s));
    renameSync(`${p}.tmp`, p);
  }

  isHandled(id: string): boolean {
    return this.state.handled.includes(id);
  }

  private markInflight(id: string): void {
    this.state.inflight = [...(this.state.inflight ?? []).filter((x) => x !== id), id];
    this.saveState();
  }

  private markHandled(id: string): void {
    this.state.inflight = (this.state.inflight ?? []).filter((x) => x !== id);
    if (!this.state.handled.includes(id)) this.state.handled.push(id);
    this.saveState();
  }

  /** Enqueue the user's posts made since the watermark that were never handled (e.g. while the dispatcher was down). */
  async catchUp(): Promise<void> {
    const prof = await this.client.profile(USER_HANDLE);
    if (!prof) return;
    for (const id of this.state.inflight ?? []) {
      if (this.queue.some((q) => q.id === id) || this.active) continue;
      const t = await this.client.thread(id).catch(() => null);
      if (t && t.node.replies.some((n) => n.post.author.kind === "agent")) this.markHandled(id);
      else this.state.inflight = (this.state.inflight ?? []).filter((x) => x !== id);
    }
    this.saveState();
    const missed = prof.posts.filter((p) => p.createdAt >= this.state.since && !this.isHandled(p.id)).reverse();
    if (missed.length) this.log(`catching up on ${missed.length} post(s)`);
    for (const p of missed) this.enqueue(p);
  }

  onEvent(e: FeedEvent): void {
    if (e.type !== "post.created") return;
    const post = e.post as FeedPost;
    if (post.author.handle === USER_HANDLE) this.enqueue(post);
    else if (!this.dry) this.onAgentPost(post);
  }

  enqueue(post: FeedPost): void {
    if (post.author.handle !== USER_HANDLE || this.isHandled(post.id) || this.queue.some((q) => q.id === post.id)) return;
    this.queue.push(post);
    this.pump();
  }

  /** Resolves once the queue is drained and nothing is running. */
  idle(): Promise<void> {
    if (!this.active && !this.queue.length) return Promise.resolve();
    return new Promise((r) => this.idleWaiters.push(r));
  }

  private pump(): void {
    while (this.active < this.concurrency && this.queue.length) {
      const post = this.queue.shift()!;
      if (this.isHandled(post.id) || (this.state.inflight ?? []).includes(post.id)) continue;
      this.markInflight(post.id);
      this.active++;
      this.handle(post)
        .catch(async (e: unknown) => {
          const msg = e instanceof Error ? e.message : String(e);
          this.log(`ERROR handling ${post.id}:`, msg);
          await this.client
            .createPost(`⚠️ I couldn't handle this (${msg.slice(0, 200)}). Reply to retry.`, { as: "dispatcher", parentId: post.id })
            .catch(() => {});
        })
        .finally(() => {
          this.markHandled(post.id);
          this.active--;
          this.pump();
          if (!this.active && !this.queue.length) {
            const w = this.idleWaiters;
            this.idleWaiters = [];
            for (const r of w) r();
          }
        });
    }
  }

  private async handle(post: FeedPost): Promise<void> {
    if (this.dry) {
      const snippet = post.body.length > 80 ? post.body.slice(0, 80) + "…" : post.body;
      await this.client.createPost(`dry-run: dispatcher received "${snippet}" (FEED_DISPATCH_DRY=1, no agent was run)`, { as: "dispatcher", parentId: post.id });
      this.log(`dry reply to ${post.id}`);
      return;
    }
    const parent = post.parentId ? (await this.client.thread(post.parentId)).node.post : null;
    const owned = loadOwned();
    const parentOwned = parent && parent.author.kind === "agent" ? owned[parent.author.handle] : undefined;
    const herdrLive =
      parentOwned && runtimeOf(parentOwned) !== "t3" && parentOwned.workspaceId !== "hc"
        ? (await agentStatus(parentOwned.herdrName).catch(() => "unknown")) !== null
        : false;
    const live = await liveHandles().catch(() => new Set(Object.keys(owned)));
    if (parentOwned && herdrLive) live.add(parentOwned.name);
    // A T3 agent stays reachable while we hold its record: its thread takes the reply as the next turn.
    for (const rec of Object.values(owned)) if (runtimeOf(rec) === "t3" && rec.t3ThreadId) live.add(rec.name);
    const config = this.getConfig();
    const memory = await this.loadMemory(post.body);
    const decision = decideConfiguredRoute({
      body: post.body,
      parent: parent ? { authorHandle: parent.author.handle, authorKind: parent.author.kind } : null,
      liveHandles: live,
      config,
    });
    if (decision.kind === "forward") {
      const rec = owned[decision.handle];
      try {
        if (rec && runtimeOf(rec) === "t3") await this.forwardT3(post, rec);
        else if (rec && rec.workspaceId !== "hc") await this.forward(post, rec);
        else await this.forwardConfigured(post, decision.handle, config);
        return;
      } catch (e) {
        this.log(`forward of ${post.id} to ${decision.handle} failed, continuing:`, e instanceof Error ? e.message : e);
      }
    }
    if (decision.kind === "mention") {
      await this.routeToConfigured(post, decision.agent, undefined, memory.project);
      return;
    }
    if (decision.kind === "plan") {
      await this.startPlan(post, decision.steps, memory.project);
      return;
    }
    await this.dispatch(post, config, memory, decision.kind === "dispatch" ? decision.planHint : undefined);
  }

  private async loadMemory(text: string): Promise<{ catalog: ProjectCatalogEntry[]; recall: RecallHit[]; project: ProjectCatalogEntry | null }> {
    const catalog = await this.client.catalog().catch(() => [] as ProjectCatalogEntry[]);
    const recall = await this.client
      .recall(text, 5)
      .then((r) => r.hits)
      .catch(() => [] as RecallHit[]);
    return { catalog, recall, project: matchProject(text, catalog) };
  }

  private withProjectCwd(agent: ConfiguredAgent, project: ProjectCatalogEntry | null): ConfiguredAgent {
    if (!project?.path) return agent;
    return { ...agent, cwd: project.path };
  }

  private async forwardConfigured(post: FeedPost, handle: string, config: AgentsConfig): Promise<void> {
    const agent = config.agents.find((a) => a.handle === handle);
    const msg = [
      `${USER_NAME} replied to you in the feed (post ${post.id}, replying to ${post.parentId}):`,
      post.body,
      ``,
      `Answer with: ${FEED_BIN} reply ${post.id} "..."  (add --final only if this finishes your task)`,
    ].join("\n");
    await hcSend(handle, msg);
    updateOwned((a) => {
      if (a[handle]) a[handle]!.lastActive = new Date().toISOString();
    });
    await this.client.patchAuthor(handle, { status: "working", tabId: handle, ...(agent ? { name: agent.name, avatar: agent.avatar, color: agent.color } : {}) }).catch(() => {});
    this.log(`forwarded ${post.id} to hc:${handle}`);
  }

  private async routeToConfigured(post: FeedPost, agent: ConfiguredAgent, task: string | undefined, project?: ProjectCatalogEntry | null): Promise<void> {
    const started = this.withProjectCwd(agent, project ?? null);
    const thread = await this.client.thread(post.rootId);
    const prompt = configuredPrompt(started, post.id, formatThread(thread, post.id), task);
    const result = await launchAgent({ agent: started, config: this.getConfig(), prompt, parentId: post.id, client: this.client, runtimes: this.rts, log: this.log, title: `@${agent.handle}: ${post.body.replace(/\s+/g, " ").slice(0, 60)}` });
    if (!result.ok) {
      await this.client.createPost(`I couldn't start @${agent.handle} (${agent.kind}). ${result.reason}`, { as: "dispatcher", parentId: post.id });
      this.log(`@${agent.handle} not started for ${post.id}: ${result.reason}`);
      return;
    }
    const where = result.runtime === "t3" ? `t3 ${result.rec.t3ThreadId}` : `hc:${agent.handle}`;
    this.log(`routed ${post.id} to @${agent.handle} (${where}${result.reused ? ", reused" : ""}${result.fallbackReason ? ", T3 fallback" : ""})`);
  }

  /** the user's reply to a live T3 agent: the thread gets it as its next turn. */
  private async forwardT3(post: FeedPost, rec: OwnedAgent): Promise<void> {
    const msg = [
      `${USER_NAME} replied to you in the feed (post ${post.id}, replying to ${post.parentId}):`,
      post.body,
      ``,
      `Answer with: ${FEED_BIN} reply ${post.id} "..."  (add --final only if this finishes your task)`,
    ].join("\n");
    const next = await this.rts.t3.send(rec, msg);
    updateOwned((a) => {
      if (a[rec.name]) a[rec.name] = { ...next, parentId: post.id };
    });
    await this.client.patchAuthor(rec.name, { status: "working" }).catch(() => {});
    this.log(`forwarded ${post.id} to t3 ${rec.t3ThreadId} (@${rec.name})`);
  }

  private async startPlan(post: FeedPost, steps: ReadonlyArray<PlanStep>, project: ProjectCatalogEntry | null): Promise<void> {
    const plan = await createPlan(this.client, { postId: post.id, steps, source: "parser", projectPath: project?.path ?? null });
    this.log(`plan ${plan.id} for ${post.id}: ${steps.map((s) => `${s.index}:@${s.handle}${s.dependsOn.length ? `<-${s.dependsOn.join(",")}` : ""}`).join(" ")}`);
    await this.serial(() => this.plans.tick());
  }

  private async startPlanStep(plan: PlanState, step: PlanStepState, task: string, threadText: string): Promise<{ runtime: "t3" | "hc"; cwd: string; t3ThreadId?: string; t3Url?: string }> {
    const config = this.getConfig();
    const base = config.agents.find((a) => a.handle === step.handle);
    if (!base) throw new Error(`no configured agent @${step.handle}`);
    if (!base.enabled) throw new Error(`@${step.handle} is disabled`);
    const agent = plan.projectPath ? { ...base, cwd: plan.projectPath } : base;
    const prompt = configuredPrompt(agent, plan.planPostId, threadText, task);
    const r = await launchAgent({
      agent,
      config,
      prompt,
      parentId: plan.planPostId,
      client: this.client,
      runtimes: this.rts,
      log: this.log,
      planId: plan.id,
      stepIndex: step.index,
      label: `Step ${step.index}/${plan.steps.length}`,
      title: `@${step.handle} step ${step.index}: ${step.instruction.slice(0, 60)}`,
    });
    if (!r.ok) throw new Error(r.reason);
    return { runtime: r.runtime, cwd: r.rec.cwd, ...(r.rec.t3ThreadId ? { t3ThreadId: r.rec.t3ThreadId } : {}), ...(r.rec.t3Url ? { t3Url: r.rec.t3Url } : {}) };
  }

  private async forward(post: FeedPost, agent: OwnedAgent): Promise<void> {
    const msg = [
      `${USER_NAME} replied to you in the feed (post ${post.id}, replying to ${post.parentId}):`,
      post.body,
      ``,
      `Answer with: ${FEED_BIN} reply ${post.id} "..."  (add --final only if this finishes your task)`,
    ].join("\n");
    await herdr(["agent", "prompt", agent.herdrName, msg], 60_000);
    updateOwned((a) => {
      if (a[agent.name]) a[agent.name]!.lastActive = new Date().toISOString();
    });
    await this.client.patchAuthor(agent.name, { status: "working" }).catch(() => {});
    this.log(`forwarded ${post.id} to ${agent.herdrName}`);
  }

  private async dispatch(
    post: FeedPost,
    config?: AgentsConfig,
    memory?: { catalog?: ProjectCatalogEntry[]; recall?: RecallHit[]; project?: ProjectCatalogEntry | null },
    planHint?: ReadonlyArray<string>,
  ): Promise<void> {
    const thread = await this.client.thread(post.rootId);
    await this.client.patchAuthor("dispatcher", { status: "working" }).catch(() => {});
    this.log(`running opus for ${post.id}${memory?.project ? ` (project ${memory.project.name})` : ""}`);
    let run: ClaudeRun;
    try {
      run = await runClaude({
        model: "opus",
        prompt: dispatcherPrompt(post, formatThread(thread, post.id), config ?? this.getConfig(), memory, planHint),
        allowedTools: [`Bash(${FEED_BIN}:*)`, "Read", "Grep", "Glob"],
        feedAs: "dispatcher",
        feedUrl: this.client.base,
        timeoutMs: this.runTimeoutMs,
        ...(memory?.project?.path ? { cwd: assertProjectsCwd(memory.project.path) } : {}),
      });
    } finally {
      await this.client.patchAuthor("dispatcher", { status: "idle" }).catch(() => {});
    }
    if (run.refused) {
      this.log(`!!! MODEL GUARD REFUSED the opus launch for ${post.id}; nothing launched, nothing posted: ${run.error}`);
      return;
    }
    if (!run.ok) this.log(`!!! opus run for ${post.id} failed (exit ${run.code}): ${run.error}`);
    const t = await this.client.thread(post.id);
    if (planHint?.length) await this.serial(() => this.plans.tick());
    if (t.node.replies.some((n) => n.post.author.handle === "dispatcher")) {
      this.log(`opus run for ${post.id} finished (${run.ok ? "ok" : `failed, exit ${run.code}`})`);
      return;
    }
    const text = run.result.trim() || (run.ok ? "" : `⚠️ dispatcher run failed (${run.error || `exit ${run.code}`}). Reply to retry.`);
    if (text) await this.client.createPost(text, { as: "dispatcher", parentId: post.id });
    this.log(`opus run for ${post.id} finished (${run.ok ? "ok" : `failed, exit ${run.code}`})${text ? ", posted fallback reply" : ""}`);
  }

  private onAgentPost(post: FeedPost): void {
    const rec = loadOwned()[post.author.handle];
    if (!rec) return;
    updateOwned((a) => {
      if (a[rec.name]) a[rec.name]!.lastActive = new Date().toISOString();
    });
    if (post.final && rec.planId && rec.stepIndex !== undefined && runtimeOf(rec) === "hc") {
      // hc has no run status: its --final post is what ends a plan step.
      const { planId, stepIndex } = rec;
      updateOwned((a) => {
        if (a[rec.name]) a[rec.name] = { ...a[rec.name]!, planId: undefined, stepIndex: undefined };
      });
      void this.serial(() => this.plans.finishStep(planId, stepIndex, { ok: true, result: post.body }));
    }
    if (post.final) void this.reapAfterFinal(rec);
  }

  /** Follows every T3 run we started: status drives the author, run end finishes plan steps, and a silent agent's last words get posted for it. */
  async watchT3(): Promise<void> {
    for (const rec of Object.values(loadOwned())) {
      if (runtimeOf(rec) !== "t3" || !rec.t3ThreadId || !rec.t3RunId) continue;
      let show;
      try {
        show = this.rts.t3.show ? await this.rts.t3.show(rec.t3ThreadId, 4) : null;
      } catch (e) {
        if (e instanceof T3Error && /not found|No thread/i.test(e.message)) {
          await this.finishT3(rec, { ok: false, text: "", error: "T3 thread is gone" });
        } else this.log(`watch t3 @${rec.name}:`, e instanceof Error ? e.message : e);
        continue;
      }
      if (!show) continue;
      const phase = phaseOf(show.thread);
      if (phase === "active") continue;
      if (phase === "waiting") {
        if (!rec.waitingNotified) {
          updateOwned((a) => {
            if (a[rec.name]) a[rec.name]!.waitingNotified = true;
          });
          await this.client
            .createPost(`@${rec.name} is waiting for an answer in T3 (approval or question). Open the thread to respond: ${rec.t3Url ?? rec.t3ThreadId}`, { as: "dispatcher", parentId: rec.parentId })
            .catch(() => {});
        }
        continue;
      }
      const text = finalAssistantText(show, rec.t3RunId);
      await this.finishT3(rec, { ok: phase === "done" || phase === "idle", text, ...(phase === "failed" ? { error: `T3 run ${show.thread.status}` } : {}) });
    }
  }

  private async finishT3(rec: OwnedAgent, run: { ok: boolean; text: string; error?: string }): Promise<void> {
    const since = rec.stepStartedAt ?? rec.createdAt;
    const prof = await this.client.profile(rec.name).catch(() => null);
    const posted = (prof?.posts ?? []).filter((p) => p.createdAt >= since);
    let result = posted.find((p) => p.final)?.body ?? posted[0]?.body ?? "";
    if (!posted.length) {
      const body = run.text || (run.ok ? "" : `⚠️ My T3 run ended (${run.error ?? "failed"}) before I posted anything.${rec.t3Url ? ` Thread: ${rec.t3Url}` : ""}`);
      if (body) {
        await this.client.createPost(body, { as: rec.name, parentId: rec.parentId, final: true }).catch((e: Error) => this.log(`fallback post for @${rec.name} failed: ${e.message}`));
        this.log(`posted @${rec.name}'s final T3 message as its reply (agent posted nothing)`);
      }
      result = body;
    }
    updateOwned((a) => {
      const r = a[rec.name];
      if (r && r.t3ThreadId === rec.t3ThreadId) a[rec.name] = { ...r, t3RunId: null, planId: undefined, stepIndex: undefined, waitingNotified: false, lastActive: new Date().toISOString() };
    });
    await this.client.patchAuthor(rec.name, { status: run.ok ? "idle" : "offline", owned: true, ...(rec.t3Url ? { t3Url: rec.t3Url } : {}) }).catch(() => {});
    this.log(`t3 run for @${rec.name} ended (${run.ok ? "ok" : run.error})`);
    if (rec.planId && rec.stepIndex !== undefined) await this.plans.finishStep(rec.planId, rec.stepIndex, { ok: run.ok, result: result || run.text, ...(run.error ? { error: run.error } : {}) });
  }

  private async reapAfterFinal(rec: OwnedAgent): Promise<void> {
    if (this.reaping.has(rec.name)) return;
    this.reaping.add(rec.name);
    try {
      if (runtimeOf(rec) === "t3") {
        // The watcher settles status when the run ends; the record stays so the user's replies still reach the thread.
        this.log(`kept t3 ${rec.t3ThreadId} for @${rec.name} after final post`);
        return;
      }
      if (rec.workspaceId === "hc") {
        // Keep the named hc terminal so the user can jump back with `hc attach <handle>`.
        await this.client.patchAuthor(rec.name, { status: "idle", tabId: rec.name, paneId: rec.paneId, owned: true }).catch(() => {});
        this.log(`kept hc:${rec.name} after final post (hc attach ${rec.name})`);
        return;
      }
      await herdr(["agent", "wait", rec.herdrName, "--until", "idle", "--until", "done", "--timeout", "600000"], 620_000);
      await this.closeLive(rec.name, "done");
      this.log(`reaped ${rec.herdrName} after final post (tab ${rec.tabId})`);
    } catch (e) {
      this.log(`reap of ${rec.herdrName} deferred to idle sweep:`, e instanceof Error ? e.message : e);
    } finally {
      this.reaping.delete(rec.name);
    }
  }

  /** Close owned tabs whose agent is gone, or not working for longer than the idle TTL. */
  async sweep(now = Date.now()): Promise<void> {
    for (const rec of Object.values(loadOwned())) {
      if (this.reaping.has(rec.name)) continue;
      if (runtimeOf(rec) === "t3") {
        if (rec.t3RunId) {
          updateOwned((a) => {
            if (a[rec.name]) a[rec.name]!.lastActive = new Date(now).toISOString();
          });
        } else if (now - Date.parse(rec.lastActive) > this.idleTtlMs) {
          await this.closeLive(rec.name, "done");
          this.log(`released t3 @${rec.name}: idle for > ${Math.round(this.idleTtlMs / 60_000)} min (thread kept in T3)`);
        }
        continue;
      }
      if (rec.workspaceId === "hc") {
        const { hcGet } = await import("./hc.ts");
        let term;
        try {
          term = await hcGet(rec.name);
        } catch (e) {
          this.log(`sweep skipped hc:${rec.name}:`, e instanceof Error ? e.message : e);
          continue;
        }
        if (!term || term.state !== "live") {
          await this.closeLive(rec.name, "offline");
          this.log(`swept hc:${rec.name}: terminal gone`);
        } else if (term.status === "blocked") {
          const { hcReadScreen, hcKeys, keysForStartupDialog } = await import("./hc.ts");
          const screen = await hcReadScreen(rec.name).catch(() => "");
          const keys = keysForStartupDialog(screen);
          if (keys) {
            await hcKeys(rec.name, keys).catch((e: Error) => this.log(`dismiss ${rec.name}:`, e.message));
            this.log(`dismissed a dialog on hc:${rec.name}`);
          }
        } else if (term.status === "working") {
          updateOwned((a) => {
            if (a[rec.name]) a[rec.name]!.lastActive = new Date(now).toISOString();
          });
        } else if (now - Date.parse(rec.lastActive) > this.idleTtlMs) {
          await this.closeLive(rec.name, "done");
          this.log(`swept hc:${rec.name}: ${term.status ?? "idle"} for > ${Math.round(this.idleTtlMs / 60_000)} min`);
        }
        continue;
      }
      let status: string | null;
      try {
        status = await agentStatus(rec.herdrName);
      } catch (e) {
        this.log(`sweep skipped ${rec.herdrName}: herdr error`, e instanceof Error ? e.message : e);
        continue;
      }
      if (status === null) {
        await this.closeLive(rec.name, "offline");
        this.log(`swept ${rec.herdrName}: herdr agent gone`);
      } else if (status === "working") {
        updateOwned((a) => {
          if (a[rec.name]) a[rec.name]!.lastActive = new Date(now).toISOString();
        });
      } else if (now - Date.parse(rec.lastActive) > this.idleTtlMs) {
        await this.closeLive(rec.name, "done");
        this.log(`swept ${rec.herdrName}: ${status} for > ${Math.round(this.idleTtlMs / 60_000)} min`);
      }
    }
  }

  private async closeLive(name: string, status: "done" | "offline"): Promise<void> {
    const rec = loadOwned()[name];
    if (rec?.planId && rec.stepIndex !== undefined) {
      // The agent went away mid-step: settle the step so the plan does not wait forever.
      await this.plans.finishStep(rec.planId, rec.stepIndex, { ok: false, result: "", error: `@${name} ${status === "offline" ? "went offline" : "was closed"} before finishing` });
    }
    if (rec && runtimeOf(rec) === "t3") await this.rts.t3.close(rec, this.client, status);
    else if (rec?.workspaceId === "hc") await closeConfigured(name, this.client, status);
    else await closeOwned(name, this.client, status);
  }

}
