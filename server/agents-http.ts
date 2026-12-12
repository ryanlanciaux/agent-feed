import type { AgentKind, AgentLiveStatus, AgentView, AgentsConfig, AgentsRoster, ConfiguredAgent } from "../src/shared/agents.ts";
import { AgentsConfigError, parseAgentsConfig, runtimeFor, sessionScopeFor } from "../src/shared/agents.ts";
import { loadAgentsConfig, watchAgentsConfig, writeAgentsConfig, type ConfigWatch } from "../dispatcher/config.ts";
import { hcLs } from "../dispatcher/hc.ts";
import { loadOwned } from "../dispatcher/herdr.ts";
import { probeKind } from "../dispatcher/launch.ts";
import type { FeedDb } from "./db.ts";
import { HttpError } from "./db.ts";
import type { SessionStore } from "./sessions.ts";

const readinessCache = new Map<AgentKind, { at: number; result: Awaited<ReturnType<typeof probeKind>> }>();
const READY_TTL_MS = 30_000;

async function readiness(kind: AgentKind): Promise<Awaited<ReturnType<typeof probeKind>>> {
  const hit = readinessCache.get(kind);
  if (hit && Date.now() - hit.at < READY_TTL_MS) return hit.result;
  const result = process.env.FEED_SKIP_KIND_PROBE === "1" ? { ok: true as const } : await probeKind(kind);
  readinessCache.set(kind, { at: Date.now(), result });
  return result;
}

export function clearReadinessCache(): void {
  readinessCache.clear();
}

export async function buildRoster(config: AgentsConfig, sessions?: SessionStore): Promise<AgentsRoster> {
  let terminals: Awaited<ReturnType<typeof hcLs>> = [];
  try {
    terminals = await hcLs();
  } catch {
    terminals = [];
  }
  const byName = new Map(terminals.filter((t) => t.name).map((t) => [t.name!, t]));
  const kinds = [...new Set(config.agents.map((a) => a.kind))];
  const ready = new Map<AgentKind, Awaited<ReturnType<typeof probeKind>>>();
  await Promise.all(
    kinds.map(async (k) => {
      ready.set(k, await readiness(k));
    }),
  );
  const owned = loadOwned();
  const sessionStats = sessions ? sessions.statsByHandle() : new Map<string, { turns: number; lastSessionAt: string | null }>();
  const agents: AgentView[] = config.agents.map((agent) => {
    const effectiveRuntime = runtimeFor(agent, config);
    const sStat = sessionStats.get(agent.handle);
    if (effectiveRuntime === "session") {
      const rec = owned[agent.handle];
      const working = Boolean(rec && rec.runtime === "session" && rec.sessionBusy);
      const r = ready.get(agent.kind) ?? { ok: true as const };
      const status: AgentLiveStatus = !agent.enabled ? "offline" : !r.ok && r.needsLogin ? "needs_login" : working ? "working" : "idle";
      return {
        ...agent,
        sessionScope: sessionScopeFor(agent),
        effectiveRuntime,
        sessionTurns: sStat?.turns ?? 0,
        lastSessionAt: sStat?.lastSessionAt ?? null,
        hcName: agent.handle,
        hcAddress: null,
        status,
        needsLogin: !r.ok && r.needsLogin,
        loginHint: !r.ok ? r.reason : null,
        live: agent.enabled && r.ok,
      };
    }
    if (effectiveRuntime === "t3") {
      const rec = owned[agent.handle];
      const live = rec?.runtime === "t3";
      const status: AgentLiveStatus = !agent.enabled ? "offline" : live ? (rec?.t3RunId ? "working" : "idle") : "offline";
      return {
        ...agent,
        effectiveRuntime,
        ...(sStat ? { sessionTurns: sStat.turns, lastSessionAt: sStat.lastSessionAt } : {}),
        hcName: agent.handle,
        hcAddress: null,
        status,
        needsLogin: false,
        loginHint: null,
        live,
        t3Url: rec?.t3Url ?? null,
      };
    }
    const term = byName.get(agent.handle);
    const live = Boolean(term && term.state === "live");
    const r = ready.get(agent.kind) ?? { ok: true as const };
    let status: AgentLiveStatus = "offline";
    if (!agent.enabled) status = "offline";
    else if (!r.ok && r.needsLogin) status = "needs_login";
    else if (live && term?.status === "working") status = "working";
    else if (live && term?.status === "blocked") status = "blocked";
    else if (live && term?.status === "done") status = "done";
    else if (live) status = "idle";
    else if (r.ok) status = "offline";
    else status = "offline";
    return {
      ...agent,
      effectiveRuntime,
      ...(sStat ? { sessionTurns: sStat.turns, lastSessionAt: sStat.lastSessionAt } : {}),
      hcName: agent.handle,
      hcAddress: live ? (term?.address ?? null) : null,
      status,
      needsLogin: !r.ok && r.needsLogin,
      loginHint: !r.ok ? r.reason : null,
      live,
    };
  });
  return { config, agents };
}

export function applyConfig(db: FeedDb, config: AgentsConfig, path: string): AgentsConfig {
  writeAgentsConfig(config, path);
  for (const agent of config.agents) db.upsertConfigured(agent);
  return config;
}

export function patchAgent(config: AgentsConfig, handle: string, patch: Record<string, unknown>): AgentsConfig {
  const index = config.agents.findIndex((a) => a.handle === handle);
  if (index < 0) throw new HttpError(404, `no configured agent '@${handle}'`);
  const current = config.agents[index]!;
  const picked = pickPatch(patch);
  const next: ConfiguredAgent = { ...current, ...picked };
  if ("runtime" in patch && !picked.runtime) delete (next as { runtime?: unknown }).runtime;
  if ("sessionScope" in patch && !picked.sessionScope) delete (next as { sessionScope?: unknown }).sessionScope;
  if ("cwd" in patch && !picked.cwd) delete (next as { cwd?: unknown }).cwd;
  const agents = config.agents.slice();
  if (next.handle !== handle) {
    if (agents.some((a) => a.handle === next.handle)) throw new HttpError(409, `handle '@${next.handle}' already exists`);
    agents.splice(index, 1, next);
  } else {
    agents[index] = next;
  }
  return parseAgentsConfig({ ...config, agents });
}

function pickPatch(patch: Record<string, unknown>): Partial<ConfiguredAgent> {
  const out: { -readonly [K in keyof ConfiguredAgent]?: ConfiguredAgent[K] } = {};
  const str = (k: keyof ConfiguredAgent) => {
    if (patch[k] === undefined) return;
    if (typeof patch[k] !== "string") throw new HttpError(400, `invalid ${k}`);
    (out as Record<string, string>)[k] = patch[k] as string;
  };
  const bool = (k: keyof ConfiguredAgent) => {
    if (patch[k] === undefined) return;
    if (typeof patch[k] !== "boolean") throw new HttpError(400, `invalid ${k}`);
    (out as Record<string, boolean>)[k] = patch[k] as boolean;
  };
  str("handle");
  str("name");
  str("avatar");
  str("color");
  str("kind");
  str("model");
  str("role");
  str("cwd");
  bool("enabled");
  bool("routable");
  const rt = patch.runtime;
  if (rt !== undefined && rt !== null && rt !== "") {
    if (rt !== "session" && rt !== "t3" && rt !== "hc") throw new HttpError(400, "invalid runtime");
    out.runtime = rt;
  }
  const sc = patch.sessionScope;
  if (sc !== undefined && sc !== null && sc !== "") {
    if (sc !== "agent" && sc !== "thread") throw new HttpError(400, "invalid sessionScope");
    out.sessionScope = sc;
  }
  return out;
}

export function addAgent(config: AgentsConfig, raw: unknown): AgentsConfig {
  const next = parseAgentsConfig({ ...config, agents: [...config.agents, raw] });
  return next;
}

export function removeAgent(config: AgentsConfig, handle: string): AgentsConfig {
  if (!config.agents.some((a) => a.handle === handle)) throw new HttpError(404, `no configured agent '@${handle}'`);
  return parseAgentsConfig({ ...config, agents: config.agents.filter((a) => a.handle !== handle) });
}

export function attachAgentsWatch(path: string, db: FeedDb, onChange: () => void): ConfigWatch {
  const watch = watchAgentsConfig(
    (config) => {
      for (const agent of config.agents) db.upsertConfigured(agent);
      onChange();
    },
    { path, onError: (e) => console.error("[api] agents config:", e.message) },
  );
  return watch;
}

export { AgentsConfigError, loadAgentsConfig };
