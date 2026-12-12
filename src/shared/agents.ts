import { Schema } from "effect";
import { parseMultiTag, type PlanStep } from "./plan.ts";
import { USER_HANDLE } from "./user.ts";

/** Agent-feed's own kinds. Independent of the herdr-orchestrate allowlist. */
export const AgentKind = Schema.Literals(["claude", "grok", "codex", "agy"]);
export type AgentKind = typeof AgentKind.Type;

export const HANDLE_RE = /^[a-z][a-z0-9-]{0,20}$/;
export const RESERVED_HANDLES = new Set([USER_HANDLE]);

/** Where an agent runs: hc terminals (default), persistent headless session, or T3 Code threads. agy has no T3 provider, so T3 falls back to hc. */
export const AgentRuntime = Schema.Literals(["session", "t3", "hc"]);
export type AgentRuntime = typeof AgentRuntime.Type;
export const DEFAULT_RUNTIME: AgentRuntime = "hc";

export const SessionScope = Schema.Literals(["agent", "thread"]);
export type SessionScope = typeof SessionScope.Type;
export const DEFAULT_SESSION_SCOPE: SessionScope = "agent";

export const CLAUDE_MODELS = ["opus", "sonnet", "claude-opus-5-5", "claude-sonnet-5-5", "fable"] as const;
export const GROK_MODELS = ["grok-4.6", "grok-4.7"] as const;
/** Models the built-in guard lets codex run ("" is the CLI default). */
export const CODEX_MODELS = ["", "gpt-6.3-astra", "gpt-5.3-codex", "gpt-5.2-codex", "gpt-5-codex-mini", "o4-mini"] as const;
/** The built-in guard lets agy run its CLI default or a gemini-/claude- family model. */
export const AGY_MODEL_RE = /^(gemini|claude)-[a-z0-9][a-z0-9.-]*$/;

export const DispatcherConfig = Schema.Struct({
  kind: AgentKind,
  model: Schema.String,
  sessionScope: Schema.optionalKey(SessionScope),
  role: Schema.optionalKey(Schema.String),
});
export type DispatcherConfig = typeof DispatcherConfig.Type;

/**
 * One orchestration lane: where a class of work goes. A lane points at a configured feed agent (`agent`, e.g. @reviewer) or names an inline
 * `kind` + `model` (kind defaults to claude). Either way the worker runs headless and silent through runSessionTurn.
 */
export const OrchestrationLane = Schema.Struct({
  description: Schema.optionalKey(Schema.String),
  agent: Schema.optionalKey(Schema.String.check(Schema.isPattern(HANDLE_RE))),
  kind: Schema.optionalKey(AgentKind),
  model: Schema.optionalKey(Schema.String),
  /** Run in an isolated git worktree on its own branch (default true). Set false for read-only lanes like review. */
  worktree: Schema.optionalKey(Schema.Boolean),
});
export type OrchestrationLane = typeof OrchestrationLane.Type;

/** Marks an agent as an accountable owner: it fans work out to silent workers (`feed work ...`) and posts the one rollup itself. */
export const Orchestration = Schema.Struct({
  lanes: Schema.Record(Schema.String, OrchestrationLane),
  /** Workers one owner may have running at once. */
  maxWorkers: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 }))),
  /** Per-worker wall clock limit. */
  timeoutMinutes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 240 }))),
  /** Finished workers (and their worktrees) older than this are pruned on the next `feed work start` (`work ls` and `work clean` never prune by age). */
  retainHours: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 720 }))),
  /** House rules injected into the owner's prompt, e.g. "Never fan out a task that touches the same file as another worker". */
  rules: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type Orchestration = typeof Orchestration.Type;

export const LANE_NAME_RE = /^[a-z][a-z0-9-]{0,20}$/;
export const DEFAULT_MAX_WORKERS = 3;
export const DEFAULT_WORKER_TIMEOUT_MINUTES = 30;
export const DEFAULT_WORKER_RETAIN_HOURS = 24;
/** Hard ceiling across all owners, whatever the config says. */
export const WORKER_HARD_CAP = 8;

export const ConfiguredAgent = Schema.Struct({
  handle: Schema.String.check(Schema.isPattern(HANDLE_RE)),
  name: Schema.String.check(Schema.isMinLength(1)),
  avatar: Schema.String.check(Schema.isMinLength(1)),
  color: Schema.String.check(Schema.isMinLength(1)),
  kind: AgentKind,
  model: Schema.String,
  role: Schema.String.check(Schema.isMinLength(1)),
  cwd: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
  enabled: Schema.Boolean,
  routable: Schema.Boolean,
  runtime: Schema.optionalKey(AgentRuntime),
  sessionScope: Schema.optionalKey(SessionScope),
  orchestration: Schema.optionalKey(Orchestration),
});
export type ConfiguredAgent = typeof ConfiguredAgent.Type;

const PoolLimit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: WORKER_HARD_CAP }));
export const PoolEntry = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(LANE_NAME_RE)),
  kind: AgentKind,
  model: Schema.String,
  capacity: PoolLimit,
  enabled: Schema.Boolean,
});
export type PoolEntry = typeof PoolEntry.Type;

export const PoolConfig = Schema.Struct({
  mode: Schema.Literals(["solo", "auto", "prefer", "max"]),
  maxWorkers: PoolLimit,
  review: Schema.Literals(["auto", "always", "off"]),
  allowMixed: Schema.Boolean,
  autoCleanup: Schema.Boolean,
  entries: Schema.Array(PoolEntry),
});
export type PoolConfig = typeof PoolConfig.Type;

export const AgentsConfig = Schema.Struct({
  maxConcurrent: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 })),
  runtime: Schema.optionalKey(AgentRuntime),
  dispatcher: Schema.optionalKey(DispatcherConfig),
  pool: Schema.optionalKey(PoolConfig),
  agents: Schema.Array(ConfiguredAgent),
});
export type AgentsConfig = typeof AgentsConfig.Type;

export class AgentsConfigError extends Error {
  readonly issues: ReadonlyArray<string>;
  constructor(issues: ReadonlyArray<string>) {
    super(issues.join("; "));
    this.issues = issues;
  }
}

export const MODEL_ID = /^[a-z0-9][a-z0-9._-]{0,99}$/i;
export const needsPrivateTree = (kind: AgentKind) => kind === "grok" || kind === "agy";

function modelOk(kind: AgentKind, model: string): string | null {
  const m = model.trim();
  if (kind === "claude") {
    if (!(CLAUDE_MODELS as ReadonlyArray<string>).includes(m) && m !== "haiku" && !(MODEL_ID.test(m) && m.startsWith("claude-"))) {
      return `claude model must be one of ${CLAUDE_MODELS.join(", ")}`;
    }
  } else if (kind === "grok") {
    if (!(MODEL_ID.test(m) && m.startsWith("grok-"))) {
      return `grok model must be one of ${GROK_MODELS.join(", ")}`;
    }
  }
  return null;
}

export function validateAgentsConfig(config: AgentsConfig): string[] {
  const issues: string[] = [];
  const poolIds = new Set<string>();
  for (const entry of config.pool?.entries ?? []) {
    if (poolIds.has(entry.id)) issues.push(`duplicate pool id '${entry.id}'`);
    poolIds.add(entry.id);
    const problem = modelOk(entry.kind, entry.model);
    if (problem) issues.push(`pool ${entry.id}: ${problem}`);
    if (entry.model !== entry.model.trim() || (entry.model && !MODEL_ID.test(entry.model)))
      issues.push(`invalid pool model for ${entry.id}`);
  }
  const seen = new Set<string>();
  if (config.dispatcher) {
    const dIssue = modelOk(config.dispatcher.kind, config.dispatcher.model);
    if (dIssue) issues.push(`@dispatcher: ${dIssue}`);
  }
  for (const agent of config.agents) {
    if (RESERVED_HANDLES.has(agent.handle)) issues.push(`handle '${agent.handle}' is reserved`);
    if (seen.has(agent.handle)) issues.push(`duplicate handle '${agent.handle}'`);
    seen.add(agent.handle);
    const modelIssue = modelOk(agent.kind, agent.model);
    if (modelIssue) issues.push(`@${agent.handle}: ${modelIssue}`);
  }
  for (const agent of config.agents) {
    if (agent.orchestration) issues.push(...validateOrchestration(agent, config));
  }
  return issues;
}

function validateOrchestration(owner: ConfiguredAgent, config: AgentsConfig): string[] {
  const issues: string[] = [];
  const orch = owner.orchestration!;
  const names = Object.keys(orch.lanes);
  if (!names.length) issues.push(`@${owner.handle}: orchestration needs at least one lane`);
  for (const name of names) {
    const lane = orch.lanes[name]!;
    const at = `@${owner.handle} lane '${name}'`;
    if (!LANE_NAME_RE.test(name)) issues.push(`${at}: lane names are lowercase letters, digits and dashes`);
    if (lane.agent !== undefined) {
      if (lane.kind !== undefined || lane.model !== undefined) issues.push(`${at}: set either agent or kind/model, not both`);
      if (lane.agent === owner.handle) issues.push(`${at}: cannot delegate to its own owner`);
      const target = agentByHandle(config, lane.agent);
      if (!target) issues.push(`${at}: no configured agent '@${lane.agent}'`);
      else if (!target.enabled) issues.push(`${at}: @${lane.agent} is disabled`);
      else if (target.orchestration) issues.push(`${at}: @${lane.agent} is itself an owner; workers cannot delegate further`);
    } else {
      if (lane.model === undefined) issues.push(`${at}: needs an agent or a model`);
      else {
        const issue = modelOk(lane.kind ?? "claude", lane.model);
        if (issue) issues.push(`${at}: ${issue}`);
      }
    }
  }
  return issues;
}

/** A lane resolved to what actually runs it. */
export interface ResolvedLane {
  readonly name: string;
  readonly kind: AgentKind;
  readonly model: string;
  readonly description: string;
  readonly worktree: boolean;
  /** Handle of the feed agent whose role briefs the worker, when the lane points at one. */
  readonly agent?: string;
  readonly role?: string;
}

export function resolveLane(config: AgentsConfig, owner: ConfiguredAgent, laneName: string): ResolvedLane {
  const lane = owner.orchestration?.lanes[laneName];
  if (!lane) {
    const known = Object.keys(owner.orchestration?.lanes ?? {});
    throw new Error(`@${owner.handle} has no lane '${laneName}'${known.length ? ` (lanes: ${known.join(", ")})` : ""}`);
  }
  if (lane.agent !== undefined) {
    const target = agentByHandle(config, lane.agent);
    if (!target || !target.enabled) throw new Error(`lane '${laneName}' points at @${lane.agent}, which is missing or disabled`);
    return {
      name: laneName,
      kind: target.kind,
      model: target.model,
      description: lane.description ?? target.role.replace(/\s+/g, " ").slice(0, 120),
      worktree: lane.worktree ?? false,
      agent: target.handle,
      role: target.role,
    };
  }
  const kind = lane.kind ?? "claude";
  const model = lane.model ?? "";
  return { name: laneName, kind, model, description: lane.description ?? `${kind}/${model || "default"}`, worktree: lane.worktree ?? true };
}

export interface EffectiveOrchestration {
  readonly maxWorkers: number;
  readonly timeoutMinutes: number;
  readonly retainHours: number;
  readonly rules: ReadonlyArray<string>;
}

export function effectiveOrchestration(orch: Orchestration): EffectiveOrchestration {
  return {
    maxWorkers: Math.min(orch.maxWorkers ?? DEFAULT_MAX_WORKERS, WORKER_HARD_CAP),
    timeoutMinutes: orch.timeoutMinutes ?? DEFAULT_WORKER_TIMEOUT_MINUTES,
    retainHours: orch.retainHours ?? DEFAULT_WORKER_RETAIN_HOURS,
    rules: (orch.rules ?? []).map((r) => r.trim()).filter(Boolean),
  };
}

export interface EffectiveDispatcher {
  readonly kind: AgentKind;
  readonly model: string;
  readonly sessionScope: SessionScope;
  readonly role?: string;
}

const VALID_KINDS: ReadonlySet<string> = new Set(["claude", "grok", "codex", "agy"]);
const VALID_SCOPES: ReadonlySet<string> = new Set(["agent", "thread"]);

/** Resolved dispatcher configuration: env overrides > agents.json dispatcher > Claude Opus agent-scoped default. */
export function effectiveDispatcher(config?: Pick<AgentsConfig, "dispatcher">, env: NodeJS.ProcessEnv = process.env): EffectiveDispatcher {
  const envKind = env.FEED_DISPATCHER_KIND?.trim().toLowerCase();
  const kind: AgentKind = envKind && VALID_KINDS.has(envKind) ? (envKind as AgentKind) : (config?.dispatcher?.kind ?? "claude");
  const envModel = env.FEED_DISPATCHER_MODEL?.trim();
  const defaultModel = kind === "claude" ? "opus" : kind === "grok" ? "grok-4.6" : "";
  const model = envModel !== undefined && envModel !== "" ? envModel : (config?.dispatcher?.model ?? defaultModel);
  const envScope = env.FEED_DISPATCHER_SCOPE?.trim().toLowerCase();
  const sessionScope: SessionScope =
    envScope && VALID_SCOPES.has(envScope) ? (envScope as SessionScope) : (config?.dispatcher?.sessionScope ?? DEFAULT_SESSION_SCOPE);
  return {
    kind,
    model,
    sessionScope,
    ...(config?.dispatcher?.role ? { role: config.dispatcher.role } : {}),
  };
}

export function effectivePool(config: AgentsConfig, primary = effectiveDispatcher(config, {})): PoolConfig {
  if (config.pool) return config.pool;
  const { kind, model } = primary;
  const capacity = Math.min(config.maxConcurrent, DEFAULT_MAX_WORKERS);
  return {
    mode: "auto", review: "auto", allowMixed: false, autoCleanup: true, maxWorkers: capacity,
    entries: [{ id: "primary", kind, model, capacity, enabled: true }],
  };
}

function omitBlankCwd(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  const rec = value as { agents?: unknown };
  if (!Array.isArray(rec.agents)) return value;
  return {
    ...rec,
    agents: rec.agents.map((agent) => {
      if (!agent || typeof agent !== "object") return agent;
      const next = { ...(agent as Record<string, unknown>) };
      if (typeof next.cwd === "string" && !next.cwd.trim()) delete next.cwd;
      return next;
    }),
  };
}

export function parseAgentsConfig(input: unknown): AgentsConfig {
  let value: unknown = input;
  if (typeof input === "string") {
    try {
      value = JSON.parse(input) as unknown;
    } catch {
      throw new AgentsConfigError(["agents config is not valid JSON"]);
    }
  }
  value = omitBlankCwd(value);
  let config: AgentsConfig;
  try {
    config = Schema.decodeUnknownSync(AgentsConfig)(value);
  } catch (e) {
    throw new AgentsConfigError([e instanceof Error ? e.message : String(e)]);
  }
  const issues = validateAgentsConfig(config);
  if (issues.length) throw new AgentsConfigError(issues);
  return config;
}

export function encodeAgentsConfig(config: AgentsConfig): string {
  const checked = parseAgentsConfig(config);
  return `${JSON.stringify(Schema.encodeSync(AgentsConfig)(checked), null, 2)}\n`;
}

export const MENTION_RE = /(^|[^A-Za-z0-9_@])@([a-z][a-z0-9_-]{0,31})/g;

export function parseMentions(body: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of body.matchAll(MENTION_RE)) {
    const h = m[2]!;
    if (!seen.has(h)) {
      seen.add(h);
      out.push(h);
    }
  }
  return out;
}

export function agentByHandle(config: AgentsConfig, handle: string): ConfiguredAgent | undefined {
  return config.agents.find((a) => a.handle === handle);
}

/** First @mention of an enabled configured agent, in body order. */
export function firstMentionedAgent(body: string, config: AgentsConfig): ConfiguredAgent | undefined {
  for (const handle of parseMentions(body)) {
    const agent = agentByHandle(config, handle);
    if (agent?.enabled) return agent;
  }
  return undefined;
}

export type RouteDecision =
  | { readonly kind: "forward"; readonly handle: string }
  | { readonly kind: "mention"; readonly agent: ConfiguredAgent }
  | { readonly kind: "plan"; readonly steps: ReadonlyArray<PlanStep> }
  | { readonly kind: "dispatch"; readonly planHint?: ReadonlyArray<string> };

export function decideConfiguredRoute(input: {
  readonly body: string;
  readonly parent: { readonly authorHandle: string; readonly authorKind: "user" | "agent" } | null;
  readonly liveHandles: ReadonlySet<string>;
  readonly config: AgentsConfig;
}): RouteDecision {
  const parent = input.parent;
  if (parent && parent.authorKind === "agent" && input.liveHandles.has(parent.authorHandle)) {
    return { kind: "forward", handle: parent.authorHandle };
  }
  const parsed = parseMultiTag(input.body, input.config);
  if (parsed.kind === "plan") return { kind: "plan", steps: parsed.steps };
  if (parsed.kind === "ambiguous") return { kind: "dispatch", planHint: parsed.handles };
  if (parsed.kind === "single") {
    const agent = agentByHandle(input.config, parsed.handle);
    if (agent) return { kind: "mention", agent };
  }
  const mentioned = firstMentionedAgent(input.body, input.config);
  if (mentioned) return { kind: "mention", agent: mentioned };
  return { kind: "dispatch" };
}

/** The runtime an agent should use: per-agent override, else the config default, else hc. agy has no T3 provider so T3 coerces to hc (session and hc both work). */
export function runtimeFor(agent: ConfiguredAgent, config?: Pick<AgentsConfig, "runtime">): AgentRuntime {
  const chosen = agent.runtime ?? config?.runtime ?? DEFAULT_RUNTIME;
  if (agent.kind === "agy" && chosen === "t3") return "hc";
  return chosen;
}

/** Session scope for a configured agent (defaults to agent-wide persistent chat). */
export function sessionScopeFor(agent: Pick<ConfiguredAgent, "sessionScope">): SessionScope {
  return agent.sessionScope ?? DEFAULT_SESSION_SCOPE;
}

export function formatAgentCatalog(config: AgentsConfig): string {
  const lines = config.agents
    .filter((a) => a.enabled)
    .map((a) => {
      const bits = [`@${a.handle}`, a.name, a.kind, a.model.trim() || "default", a.routable ? "routable" : "mention-only"];
      return `- ${bits.join(" · ")}: ${a.role.replace(/\s+/g, " ").slice(0, 200)}`;
    });
  return lines.length ? lines.join("\n") : "(no enabled agents)";
}

export const DEFAULT_MAX_CONCURRENT = 3;


export const AgentLiveStatus = Schema.Literals(["idle", "working", "done", "offline", "blocked", "needs_login"]);
export type AgentLiveStatus = typeof AgentLiveStatus.Type;

export const AgentView = Schema.Struct({
  handle: ConfiguredAgent.fields.handle,
  name: ConfiguredAgent.fields.name,
  avatar: ConfiguredAgent.fields.avatar,
  color: ConfiguredAgent.fields.color,
  kind: ConfiguredAgent.fields.kind,
  model: ConfiguredAgent.fields.model,
  role: ConfiguredAgent.fields.role,
  cwd: ConfiguredAgent.fields.cwd,
  enabled: ConfiguredAgent.fields.enabled,
  routable: ConfiguredAgent.fields.routable,
  runtime: ConfiguredAgent.fields.runtime,
  sessionScope: ConfiguredAgent.fields.sessionScope,
  effectiveRuntime: AgentRuntime,
  t3Url: Schema.optionalKey(Schema.NullOr(Schema.String)),
  sessionTurns: Schema.optionalKey(Schema.Number),
  lastSessionAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  hcName: Schema.String,
  hcAddress: Schema.NullOr(Schema.String),
  status: AgentLiveStatus,
  needsLogin: Schema.Boolean,
  loginHint: Schema.NullOr(Schema.String),
  live: Schema.Boolean,
});
export type AgentView = typeof AgentView.Type;

export const AgentsRoster = Schema.Struct({
  config: AgentsConfig,
  agents: Schema.Array(AgentView),
});
export type AgentsRoster = typeof AgentsRoster.Type;

export const ModelOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
});
export type ModelOption = typeof ModelOption.Type;

export const ModelsCatalog = Schema.Struct({
  sources: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  grokLoginRequired: Schema.optionalKey(Schema.Boolean),
  claude: Schema.Array(ModelOption),
  grok: Schema.Array(ModelOption),
  codex: Schema.Array(ModelOption),
  agy: Schema.Array(ModelOption),
});
export type ModelsCatalog = typeof ModelsCatalog.Type;
