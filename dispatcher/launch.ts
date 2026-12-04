import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import type { AgentKind, AgentsConfig, ConfiguredAgent } from "../src/shared/agents.ts";
import { agentByHandle } from "../src/shared/agents.ts";
import { FeedClient, formatThread } from "./client.ts";
import { blockedStartupReason, hcGet, hcKillOwned, hcReadScreen, hcRun, hcSend, hcWaitReady, kindCommand, resolveAgentCwd, type HcStatus, type HcTerminal } from "./hc.ts";
import { FEED_BIN, KEY_VARS, REPO, bins, envInt, guard, loadOwned, run, saveOwned, scrubbedEnv, updateOwned, type OwnedAgent, type SpawnModel } from "./herdr.ts";
import { USER_HANDLE, USER_NAME } from "../src/shared/api.ts";

export type KindReadiness = { ok: true } | { ok: false; needsLogin: boolean; reason: string };

export async function probeKind(kind: AgentKind): Promise<KindReadiness> {
  const env = scrubbedEnv();
  if (kind === "claude") {
    const g = await guard("opus", ["--dangerously-skip-permissions"]);
    if (g.code !== 0) return { ok: false, needsLogin: /NOT_SUBSCRIPTION|login|logged/i.test(g.stderr + g.stdout), reason: (g.stderr || g.stdout).trim() || "claude model-guard refused" };
    return { ok: true };
  }
  if (kind === "grok") {
    const g = await run(bins().guard, ["launch", "grok", "env", ...KEY_VARS.flatMap((k) => ["-u", k]), "grok", "-m", "grok-4.6"], { timeoutMs: 60_000, env });
    if (g.code !== 0) return { ok: false, needsLogin: /login|oidc|NOT_SUBSCRIPTION/i.test(g.stderr + g.stdout), reason: (g.stderr || g.stdout).trim() || "grok model-guard refused" };
    return { ok: true };
  }
  if (kind === "codex") {
    const bin = process.env.FEED_CODEX_BIN ?? resolve(homedir(), ".local/bin/codex");
    if (!existsSync(bin)) return { ok: false, needsLogin: true, reason: "codex CLI is not installed" };
    const r = await run(bin, ["login", "status"], { timeoutMs: 20_000, env });
    const out = `${r.stdout}\n${r.stderr}`;
    if (r.code === 0 && /logged in/i.test(out)) return { ok: true };
    return { ok: false, needsLogin: true, reason: "codex is not logged in. Run: codex login" };
  }
  const bin = process.env.FEED_AGY_BIN ?? resolve(homedir(), ".local/bin/agy");
  if (!existsSync(bin)) return { ok: false, needsLogin: true, reason: "agy CLI is not installed at ~/.local/bin/agy" };
  return { ok: true };
}

export function configuredPrompt(agent: ConfiguredAgent, postId: string, threadText: string, task?: string): string {
  const f = FEED_BIN;
  return [
    agent.role.trim(),
    ``,
    `You are posting in agent-feed, a Twitter-like feed ${USER_NAME} (@${USER_HANDLE}) reads. Your handle is @${agent.handle}.`,
    `A task arrived as post [${postId}]. Reply in that thread.`,
    task ? `Task from the dispatcher:\n${task.trim()}` : "",
    ``,
    `Thread (▶ marks the post you should reply to):`,
    threadText,
    ``,
    `How to act:`,
    `- Reply with: ${f} reply ${postId} "<text>"  (your identity is preset as @${agent.handle}; for long text: echo "..." | ${f} reply ${postId} -).`,
    `- Write like a reply on X: short, direct, friendly. Markdown is fine.`,
    `- When your work is finished, add --final on the last reply: ${f} reply ${postId} --final "..."`,
    `- If ${USER_NAME} replies to you later, that message is forwarded here; answer with ${f} reply <their post id> "...".`,
    `- Look up projects, facts, and earlier posts with: ${f} recall "<query>".`,
    `- Record only durable facts or decisions with: ${f} remember --type fact|decision --name "<short name>" "<summary>" [--link about:project:<repo>]. Do not remember greetings or one-off tasks.`,
    `- When you finish UI or feature work, make a short honest 9:16 Remotion explainer of the real feature (see skills/record-reel/SKILL.md) and attach it to your reply: ${f} reel explain <props.json> --parent <your reply id> --caption "<one line>" [--media <real screenshot or clip>] [--card <kanban id>]. Raw recordings still work: ${f} reel --parent <id> --caption "<one line>" <clip.mp4>. Link the agent-kanban card when there is one; otherwise the thread is the reference. Do not fake data.`,
    `Do not create unrelated top-level posts unless something needs to stand on its own.`,
  ]
    .filter((l) => l !== "")
    .join("\n");
}

function pathForAgent(): string {
  const binDir = resolve(REPO, "bin");
  const local = resolve(homedir(), ".local/bin");
  const rest = process.env.PATH ?? "/usr/bin:/bin";
  return `${binDir}:${local}:${rest}`;
}

export interface LaunchResult {
  terminal: HcTerminal;
  reused: boolean;
  readiness: KindReadiness;
}

export async function ensureConfiguredAgent(
  agent: ConfiguredAgent,
  prompt: string,
  feedUrl: string,
): Promise<LaunchResult> {
  const cwd = resolveAgentCwd(agent.cwd);
  const readiness = await probeKind(agent.kind);
  if (!readiness.ok) return { terminal: { address: "", name: agent.handle, state: "offline", status: "offline" }, reused: false, readiness };

  if (agent.kind === "claude") {
    const g = await guard(agent.model.trim() || "sonnet", ["--effort", "medium", "--dangerously-skip-permissions"]);
    if (g.code !== 0) {
      return {
        terminal: { address: "", name: agent.handle, state: "offline", status: "offline" },
        reused: false,
        readiness: { ok: false, needsLogin: false, reason: `MODEL_GUARD REFUSED, not launching: ${(g.stderr || g.stdout).trim()}` },
      };
    }
  }

  const existing = await hcGet(agent.handle);
  if (existing && existing.state === "live") {
    try {
      await hcSend(agent.handle, prompt);
    } catch (e) {
      // If it is blocked (trust or permission), surface that rather than launching a second terminal.
      const now = await hcGet(agent.handle);
      if (now?.status === "blocked") {
        const screen = await hcReadScreen(agent.handle).catch(() => "");
        return { terminal: now, reused: true, readiness: { ok: false, needsLogin: false, reason: blockedStartupReason({ handle: agent.handle, cwd, screen, userName: USER_NAME }) } };
      }
      throw e;
    }
    return { terminal: (await hcGet(agent.handle)) ?? existing, reused: true, readiness };
  }

  const argv = kindCommand(agent, prompt, { feedAs: agent.handle, feedUrl, path: pathForAgent() });
  const terminal = await hcRun({ name: agent.handle, cwd, argv, timeoutMs: 30_000 });
  const ready = await hcWaitReady(agent.handle, 90_000);
  if (ready.status === "blocked") {
    const screen = await hcReadScreen(agent.handle).catch(() => "");
    return { terminal: ready, reused: false, readiness: { ok: false, needsLogin: false, reason: blockedStartupReason({ handle: agent.handle, cwd, screen, userName: USER_NAME }) } };
  }
  return { terminal: ready, reused: false, readiness };
}

export function rememberOwned(agent: ConfiguredAgent, terminal: HcTerminal, parentId: string, cwd: string): OwnedAgent {
  const now = new Date().toISOString();
  const rec: OwnedAgent = {
    name: agent.handle,
    herdrName: agent.handle,
    paneId: terminal.address,
    tabId: agent.handle,
    workspaceId: "hc",
    parentId,
    model: (agent.kind === "claude" && (agent.model === "opus" || agent.model === "sonnet") ? agent.model : "sonnet") as SpawnModel,
    cwd,
    createdAt: now,
    lastActive: now,
  };
  updateOwned((a) => {
    a[agent.handle] = rec;
  });
  return rec;
}

export async function spawnConfigured(
  agent: ConfiguredAgent,
  parentId: string,
  task: string,
  client: FeedClient,
  config?: AgentsConfig,
): Promise<{ rec: OwnedAgent; runtime: "t3" | "hc"; fallbackReason?: string }> {
  const { launchAgent, liveStepCount } = await import("./runtime.ts");
  const max = envInt("FEED_MAX_AGENTS", 0);
  const owned = loadOwned();
  const limit = max > 0 ? max : undefined;
  // FEED_MAX_AGENTS still wins when set; it counts live steps on both runtimes (idle T3 threads do not count).
  const live = liveStepCount(owned);
  if (limit !== undefined && live >= limit && !owned[agent.handle]) {
    throw new Error(`${live} sub-agents are already live (limit ${limit}); wait for one to finish`);
  }
  const thread = await client.thread(parentId);
  const prompt = configuredPrompt(agent, parentId, formatThread(thread, parentId), task);
  const result = await launchAgent({ agent, ...(config ? { config } : {}), prompt, parentId, client, title: `@${agent.handle}: ${task.replace(/\s+/g, " ").slice(0, 60)}` });
  if (!result.ok) throw new Error(result.reason);
  return { rec: result.rec, runtime: result.runtime, ...(result.fallbackReason ? { fallbackReason: result.fallbackReason } : {}) };
}

export async function closeConfigured(handle: string, client: FeedClient, status: "done" | "offline" = "done"): Promise<boolean> {
  const rec = loadOwned()[handle];
  if (!rec) {
    await hcKillOwned(handle).catch(() => {});
    return false;
  }
  await hcKillOwned(handle).catch((e: Error) => console.error(`[reaper] hc kill ${handle}:`, e.message));
  updateOwned((a) => {
    delete a[handle];
  });
  await client.patchAuthor(handle, { status, paneId: null, tabId: handle, owned: false }).catch((e: Error) => console.error("[reaper] patch", e.message));
  return true;
}

export function liveHandlesFromOwned(): Set<string> {
  return new Set(Object.keys(loadOwned()));
}

export async function liveHandles(): Promise<Set<string>> {
  const { hcLs } = await import("./hc.ts");
  const set = new Set<string>();
  try {
    for (const t of await hcLs()) {
      if (t.state === "live" && t.name) set.add(t.name);
    }
  } catch {
    // hc errors: liveness is also checked via herdr agentStatus for legacy owned agents
  }
  return set;
}

export function resolveSpawnAgent(config: AgentsConfig, handle: string): ConfiguredAgent {
  const agent = agentByHandle(config, handle);
  if (!agent) throw new Error(`no configured agent '@${handle}'`);
  if (!agent.enabled) throw new Error(`@${handle} is disabled`);
  return agent;
}

export function statusFromHc(status: HcStatus | null, fallback: "idle" | "working" | "done" | "offline" = "idle"): "idle" | "working" | "done" | "offline" {
  if (status === "working") return "working";
  if (status === "done") return "done";
  if (status === "offline" || status === "error") return "offline";
  if (status === "idle" || status === "blocked") return "idle";
  return fallback;
}
