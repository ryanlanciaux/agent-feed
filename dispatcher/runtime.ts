import type { AgentRuntime as RuntimeName, AgentsConfig, ConfiguredAgent } from "../src/shared/agents.ts";
import { runtimeFor } from "../src/shared/agents.ts";
import type { FeedClient } from "./client.ts";
import { assertProjectsCwd, hcSend } from "./hc.ts";
import { FEED_BIN, loadOwned, updateOwned, type OwnedAgent, type SpawnModel } from "./herdr.ts";
import { closeConfigured, ensureConfiguredAgent, statusFromHc, type LaunchResult } from "./launch.ts";
import { localThreadUrl, phaseOf, T3Cli, T3Error, t3ModelSelection, type T3ShowResult } from "./t3.ts";

export type { RuntimeName };

export interface StartRequest {
  /** cwd already resolved (matched project or configured cwd). */
  readonly agent: ConfiguredAgent;
  readonly prompt: string;
  /** The post the agent was asked to reply under. */
  readonly parentId: string;
  readonly feedUrl: string;
  readonly title: string;
  readonly planId?: string;
  readonly stepIndex?: number;
}

export type StartOutcome =
  | { readonly ok: true; readonly rec: OwnedAgent; readonly reused: boolean; readonly hcAddress?: string; readonly hcStatus?: LaunchResult["terminal"]["status"] }
  | { readonly ok: false; readonly reason: string; readonly needsLogin: boolean; readonly fallbackOk: boolean };

export interface AgentRuntime {
  readonly name: RuntimeName;
  start(req: StartRequest): Promise<StartOutcome>;
  /** Deliver a message to a live agent (queued as its next turn when busy). */
  send(rec: OwnedAgent, message: string): Promise<OwnedAgent>;
  close(rec: OwnedAgent, client: FeedClient, status: "done" | "offline"): Promise<void>;
  /** After the jump-in line is posted: null when the run looks healthy, else why it failed right away. */
  confirm?(rec: OwnedAgent): Promise<string | null>;
  /** Thread state, for runtimes that have one (T3). */
  show?(threadId: string, messages?: number): Promise<T3ShowResult>;
}

function ownedModel(agent: ConfiguredAgent): SpawnModel {
  return (agent.kind === "claude" && (agent.model === "opus" || agent.model === "sonnet") ? agent.model : "sonnet") as SpawnModel;
}

/** T3 threads run without FEED_AS/FEED_URL in their env, so every feed command in the prompt carries them explicitly. */
export function t3Prompt(prompt: string, handle: string, feedUrl: string): string {
  const cmd = `FEED_URL=${feedUrl} ${FEED_BIN} --as ${handle}`;
  const body = prompt
    .replaceAll(`${FEED_BIN} `, `${cmd} `)
    .replaceAll(`your identity is preset as @${handle}`, `your identity is set by --as ${handle}`)
    .replaceAll(`your identity is preset`, `your identity is set by --as ${handle}`);
  return [
    `(Runtime: you are running as a T3 Code thread. FEED_AS is not set in your shell, so always post with the exact feed command shown below, including FEED_URL=... and --as ${handle}. Never post as anyone else.)`,
    ``,
    body,
  ].join("\n");
}

/** Today's hc launch, unchanged. */
export class HcRuntime implements AgentRuntime {
  readonly name = "hc" as const;
  readonly ensure: typeof ensureConfiguredAgent;
  constructor(ensure: typeof ensureConfiguredAgent = ensureConfiguredAgent) {
    this.ensure = ensure;
  }

  async start(req: StartRequest): Promise<StartOutcome> {
    const stepStartedAt = new Date().toISOString();
    const result = await this.ensure(req.agent, req.prompt, req.feedUrl);
    if (!result.readiness.ok) return { ok: false, reason: result.readiness.reason, needsLogin: result.readiness.needsLogin, fallbackOk: false };
    const now = new Date().toISOString();
    const rec: OwnedAgent = {
      name: req.agent.handle,
      herdrName: req.agent.handle,
      paneId: result.terminal.address,
      tabId: req.agent.handle,
      workspaceId: "hc",
      parentId: req.parentId,
      model: ownedModel(req.agent),
      cwd: assertProjectsCwd(req.agent.cwd),
      createdAt: now,
      lastActive: now,
      runtime: "hc",
      stepStartedAt,
      ...(req.planId ? { planId: req.planId, stepIndex: req.stepIndex } : {}),
    };
    updateOwned((a) => {
      a[req.agent.handle] = rec;
    });
    return { ok: true, rec, reused: result.reused, hcAddress: result.terminal.address, hcStatus: result.terminal.status };
  }

  async send(rec: OwnedAgent, message: string): Promise<OwnedAgent> {
    const stepStartedAt = new Date().toISOString();
    await hcSend(rec.name, message);
    return touch(rec.name, { stepStartedAt }) ?? rec;
  }

  async close(rec: OwnedAgent, client: FeedClient, status: "done" | "offline"): Promise<void> {
    await closeConfigured(rec.name, client, status);
  }
}

function touch(name: string, patch: Partial<OwnedAgent>): OwnedAgent | undefined {
  let out: OwnedAgent | undefined;
  updateOwned((a) => {
    const r = a[name];
    if (!r) return;
    a[name] = { ...r, ...patch, lastActive: new Date().toISOString() };
    out = a[name];
  });
  return out;
}

export interface T3RuntimeOpts {
  /** How long to watch a fresh run for an immediate provider failure (bad model, provider down) before calling the start good. */
  readonly startProbeMs?: number;
  readonly pollMs?: number;
}

export class T3Runtime implements AgentRuntime {
  readonly name = "t3" as const;
  readonly cli: T3Cli;
  private readonly probeMs: number;
  private readonly pollMs: number;
  constructor(cli: T3Cli = new T3Cli(), opts: T3RuntimeOpts = {}) {
    this.cli = cli;
    this.probeMs = opts.startProbeMs ?? 4_000;
    this.pollMs = opts.pollMs ?? 1_000;
  }

  async start(req: StartRequest): Promise<StartOutcome> {
    const sel = t3ModelSelection(req.agent);
    if (!sel) return { ok: false, reason: `${req.agent.kind} has no T3 provider`, needsLogin: false, fallbackOk: true };
    let cwd: string;
    try {
      cwd = assertProjectsCwd(req.agent.cwd);
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : String(e), needsLogin: false, fallbackOk: false };
    }
    const prompt = t3Prompt(req.prompt, req.agent.handle, req.feedUrl);
    // Stamped before the start: anything the agent posts from here on counts as its reply for this step.
    const stepStartedAt = new Date().toISOString();
    try {
      await this.cli.ensureProject(cwd);
      const started = await this.cli.start({ cwd, title: req.title, provider: sel.provider, model: sel.model, message: prompt });
      const show = await this.cli.show(started.threadId, 1);
      const now = new Date().toISOString();
      const rec: OwnedAgent = {
        name: req.agent.handle,
        herdrName: req.agent.handle,
        paneId: "",
        tabId: req.agent.handle,
        workspaceId: "t3",
        parentId: req.parentId,
        model: ownedModel(req.agent),
        cwd,
        createdAt: now,
        lastActive: now,
        runtime: "t3",
        t3ThreadId: started.threadId,
        t3ProjectId: started.projectId,
        t3Url: localThreadUrl(show.thread.link),
        t3RunId: started.runId ?? show.thread.latestRunId,
        feedUrl: req.feedUrl,
        stepStartedAt,
        ...(req.planId ? { planId: req.planId, stepIndex: req.stepIndex } : {}),
      };
      updateOwned((a) => {
        a[req.agent.handle] = rec;
      });
      return { ok: true, rec, reused: false };
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      return { ok: false, reason, needsLogin: false, fallbackOk: true };
    }
  }

  /** A run that fails within the first seconds means the provider or model could not start: report it so the caller can fall back. */
  async confirm(rec: OwnedAgent): Promise<string | null> {
    if (!rec.t3ThreadId) return null;
    const failure = await this.probe(rec.t3ThreadId);
    if (failure) {
      updateOwned((a) => {
        if (a[rec.name]?.t3ThreadId === rec.t3ThreadId) delete a[rec.name];
      });
    }
    return failure;
  }

  private async probe(threadId: string): Promise<string | null> {
    const deadline = Date.now() + this.probeMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, this.pollMs));
      const show = await this.cli.show(threadId, 2).catch(() => null);
      if (!show) continue;
      const phase = phaseOf(show.thread);
      if (phase === "failed") {
        const last = show.messages.filter((m) => m.role === "assistant").pop()?.text;
        return `T3 run ${show.thread.status}${last ? `: ${last.slice(0, 200)}` : ""}`;
      }
      if (phase === "done" || phase === "waiting") return null;
    }
    return null;
  }

  show(threadId: string, messages = 4): Promise<T3ShowResult> {
    return this.cli.show(threadId, messages);
  }

  async send(rec: OwnedAgent, message: string): Promise<OwnedAgent> {
    if (!rec.t3ThreadId) throw new T3Error(`@${rec.name} has no T3 thread`);
    const stepStartedAt = new Date().toISOString();
    const r = await this.cli.send(rec.t3ThreadId, t3Prompt(message, rec.name, rec.feedUrl ?? process.env.FEED_URL ?? "http://127.0.0.1:5361"));
    return touch(rec.name, { t3RunId: r.runId ?? rec.t3RunId ?? null, stepStartedAt, waitingNotified: false }) ?? rec;
  }

  async close(rec: OwnedAgent, client: FeedClient, status: "done" | "offline"): Promise<void> {
    // T3 threads stay in T3 for the user to read; only our record and the author status go.
    updateOwned((a) => {
      delete a[rec.name];
    });
    await client.patchAuthor(rec.name, { status, paneId: null, tabId: rec.name, owned: false }).catch(() => {});
  }
}

export interface Runtimes {
  readonly t3: AgentRuntime;
  readonly hc: AgentRuntime;
}

let defaultRuntimes: Runtimes | undefined;
export function runtimes(): Runtimes {
  defaultRuntimes ??= { t3: new T3Runtime(), hc: new HcRuntime() };
  return defaultRuntimes;
}

export function runtimeOf(rec: OwnedAgent): RuntimeName {
  return rec.runtime ?? (rec.workspaceId === "t3" ? "t3" : "hc");
}

/** FEED_RUNTIME=t3 opts every eligible agent into T3 (agy still stays on hc). FEED_RUNTIME=hc forces hc. Otherwise agents.json and DEFAULT_RUNTIME decide. */
export function selectRuntime(agent: ConfiguredAgent, config: AgentsConfig | undefined, env: NodeJS.ProcessEnv = process.env): RuntimeName {
  if (env.FEED_RUNTIME === "hc") return "hc";
  if (env.FEED_RUNTIME === "t3") return agent.kind === "agy" ? "hc" : "t3";
  return runtimeFor(agent, config);
}

/** Steps in flight across both runtimes: T3 records with an active run, and every hc record (a live terminal). */
export function liveStepCount(owned: Record<string, OwnedAgent> = loadOwned()): number {
  return Object.values(owned).filter((r) => (runtimeOf(r) === "t3" ? Boolean(r.t3RunId) : true)).length;
}

export function isBusy(rec: OwnedAgent | undefined): boolean {
  if (!rec) return false;
  return runtimeOf(rec) === "t3" ? Boolean(rec.t3RunId) : false;
}

export interface LaunchOpts {
  readonly agent: ConfiguredAgent;
  readonly config?: AgentsConfig;
  readonly prompt: string;
  readonly parentId: string;
  readonly client: FeedClient;
  readonly title?: string;
  readonly planId?: string;
  readonly stepIndex?: number;
  /** Prefix for the @dispatcher step line, e.g. "Step 2/3". */
  readonly label?: string;
  readonly runtimes?: Runtimes;
  readonly env?: NodeJS.ProcessEnv;
  readonly log?: (...a: unknown[]) => void;
}

export type LaunchOutcome =
  | { readonly ok: true; readonly rec: OwnedAgent; readonly runtime: RuntimeName; readonly reused: boolean; readonly fallbackReason?: string; readonly stepPostId?: string }
  | { readonly ok: false; readonly reason: string; readonly needsLogin: boolean };

/** Start (or reuse) an agent on its runtime, falling back from T3 to hc, then mark its author and post the jump-in line. */
export async function launchAgent(o: LaunchOpts): Promise<LaunchOutcome> {
  const rts = o.runtimes ?? runtimes();
  const log = o.log ?? (() => {});
  const wanted = selectRuntime(o.agent, o.config, o.env);
  const req: StartRequest = {
    agent: o.agent,
    prompt: o.prompt,
    parentId: o.parentId,
    feedUrl: o.client.base,
    title: o.title ?? `@${o.agent.handle}: ${o.prompt.split("\n").find((l) => l.trim())?.slice(0, 60) ?? "task"}`,
    ...(o.planId ? { planId: o.planId, stepIndex: o.stepIndex } : {}),
  };
  let fallbackReason: string | undefined;
  let outcome: StartOutcome;
  let runtime: RuntimeName = wanted;
  if (wanted === "t3") {
    const existing = loadOwned()[o.agent.handle];
    if (existing && runtimeOf(existing) === "t3" && existing.t3ThreadId && isBusy(existing) && !o.planId) {
      // Same as hc reuse: a busy agent gets the new task as its next turn.
      const rec = await rts.t3.send(existing, o.prompt).catch(() => null);
      if (rec) outcome = { ok: true, rec: { ...rec, parentId: o.parentId }, reused: true };
      else outcome = await rts.t3.start(req);
    } else outcome = await rts.t3.start(req);
    if (!outcome.ok && outcome.fallbackOk) {
      fallbackReason = outcome.reason;
      log(`T3 start for @${o.agent.handle} failed, falling back to hc: ${outcome.reason}`);
      runtime = "hc";
      outcome = await rts.hc.start(req);
    }
  } else outcome = await rts.hc.start(req);
  if (!outcome.ok) return { ok: false, reason: fallbackReason ? `T3: ${fallbackReason}; hc: ${outcome.reason}` : outcome.reason, needsLogin: outcome.needsLogin };

  const rec = outcome.rec;
  await o.client
    .patchAuthor(o.agent.handle, {
      status: runtime === "hc" ? statusFromHc(outcome.hcStatus ?? null, "working") : "working",
      paneId: runtime === "hc" ? outcome.hcAddress || null : null,
      tabId: o.agent.handle,
      owned: true,
      model: o.agent.model.trim() || o.agent.kind,
      name: o.agent.name,
      avatar: o.agent.avatar,
      color: o.agent.color,
      bio: o.agent.role.replace(/\s+/g, " ").slice(0, 240),
      ...(runtime === "t3" && rec.t3Url ? { t3Url: rec.t3Url } : {}),
    })
    .catch(() => {});
  const label = o.label ? `${o.label}: ` : "";
  let line: string | null = null;
  if (runtime === "t3" && rec.t3Url) line = `${label}@${o.agent.handle} is ${outcome.reused ? "picking this up next" : "on it"} in T3: ${rec.t3Url}`;
  else if (fallbackReason) line = `${label}T3 was unavailable (${fallbackReason.slice(0, 160)}), so @${o.agent.handle} runs on hc instead. Attach with \`hc attach ${o.agent.handle}\`.`;
  else if (o.label) line = `${label}@${o.agent.handle} is on it (hc). Attach with \`hc attach ${o.agent.handle}\`.`;
  let stepPostId: string | undefined;
  if (line) stepPostId = await o.client.createPost(line, { as: "dispatcher", parentId: o.parentId }).then((p) => p.id).catch(() => undefined);
  if (runtime === "t3" && !outcome.reused && rts.t3.confirm) {
    const failure = await rts.t3.confirm(rec);
    if (failure) {
      log(`T3 run for @${o.agent.handle} failed right away, falling back to hc: ${failure}`);
      const hc = await rts.hc.start(req);
      if (!hc.ok) return { ok: false, reason: `T3: ${failure}; hc: ${hc.reason}`, needsLogin: hc.needsLogin };
      await o.client
        .patchAuthor(o.agent.handle, { status: statusFromHc(hc.hcStatus ?? null, "working"), paneId: hc.hcAddress || null, tabId: o.agent.handle, owned: true, t3Url: null })
        .catch(() => {});
      await o.client
        .createPost(`${label}The T3 run failed right away (${failure.slice(0, 160)}), so @${o.agent.handle} runs on hc instead. Attach with \`hc attach ${o.agent.handle}\`.`, { as: "dispatcher", parentId: o.parentId })
        .catch(() => {});
      return { ok: true, rec: hc.rec, runtime: "hc", reused: hc.reused, fallbackReason: failure, ...(stepPostId ? { stepPostId } : {}) };
    }
  }
  return { ok: true, rec, runtime, reused: outcome.reused, ...(fallbackReason ? { fallbackReason } : {}), ...(stepPostId ? { stepPostId } : {}) };
}
