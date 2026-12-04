import { Schema } from "effect";
import { parseMultiTag, type PlanStep } from "./plan.ts";
import { USER_HANDLE } from "./user.ts";

/** Agent-feed's own kinds. Independent of the herdr-orchestrate allowlist. */
export const AgentKind = Schema.Literals(["claude", "grok", "codex", "agy"]);
export type AgentKind = typeof AgentKind.Type;

export const HANDLE_RE = /^[a-z][a-z0-9-]{0,20}$/;
export const RESERVED_HANDLES = new Set([USER_HANDLE]);

/** Where an agent runs: hc terminals (default) or T3 Code threads. agy has no T3 provider, so it always runs on hc. */
export const AgentRuntime = Schema.Literals(["t3", "hc"]);
export type AgentRuntime = typeof AgentRuntime.Type;
export const DEFAULT_RUNTIME: AgentRuntime = "hc";

export const CLAUDE_MODELS = ["opus", "sonnet", "claude-opus-5-5", "claude-sonnet-5-5", "fable"] as const;
export const GROK_MODELS = ["grok-4.6", "grok-4.7"] as const;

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
});
export type ConfiguredAgent = typeof ConfiguredAgent.Type;

export const AgentsConfig = Schema.Struct({
  maxConcurrent: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 })),
  runtime: Schema.optionalKey(AgentRuntime),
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

function modelOk(kind: AgentKind, model: string): string | null {
  const m = model.trim();
  if (kind === "claude") {
    if (!(CLAUDE_MODELS as ReadonlyArray<string>).includes(m)) {
      return `claude model must be one of ${CLAUDE_MODELS.join(", ")}`;
    }
  } else if (kind === "grok") {
    if (!(GROK_MODELS as ReadonlyArray<string>).includes(m)) {
      return `grok model must be one of ${GROK_MODELS.join(", ")}`;
    }
  }
  return null;
}

export function validateAgentsConfig(config: AgentsConfig): string[] {
  const issues: string[] = [];
  const seen = new Set<string>();
  for (const agent of config.agents) {
    if (RESERVED_HANDLES.has(agent.handle)) issues.push(`handle '${agent.handle}' is reserved`);
    if (seen.has(agent.handle)) issues.push(`duplicate handle '${agent.handle}'`);
    seen.add(agent.handle);
    const modelIssue = modelOk(agent.kind, agent.model);
    if (modelIssue) issues.push(`@${agent.handle}: ${modelIssue}`);
  }
  return issues;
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

/** The runtime an agent should use: per-agent override, else the config default, else hc. agy always runs on hc. */
export function runtimeFor(agent: ConfiguredAgent, config?: Pick<AgentsConfig, "runtime">): AgentRuntime {
  if (agent.kind === "agy") return "hc";
  return agent.runtime ?? config?.runtime ?? DEFAULT_RUNTIME;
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
  effectiveRuntime: AgentRuntime,
  t3Url: Schema.optionalKey(Schema.NullOr(Schema.String)),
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
