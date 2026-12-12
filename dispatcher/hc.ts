import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve, sep } from "node:path";
import type { AgentKind, ConfiguredAgent } from "../src/shared/agents.ts";
import { normalizeAgyModel } from "../server/models.ts";
import { bins as herdrBins, isUnattended, projectsDir, resolveCliBin, run, scrubbedEnv, type RunResult } from "./herdr.ts";

export const hcBin = () => resolveCliBin("FEED_HC_BIN", "hc");

export async function hc(args: ReadonlyArray<string>, opts: { timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<RunResult & { json: Record<string, unknown> | null }> {
  const r = await run(hcBin(), ["--json", ...args], { timeoutMs: opts.timeoutMs ?? 60_000, env: opts.env ?? scrubbedEnv() });
  let json: Record<string, unknown> | null = null;
  const text = (r.stdout.trim() || r.stderr.trim()).trim();
  if (text.startsWith("{") || text.startsWith("[")) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
  }
  return { ...r, json };
}

export function expandCwd(cwd: string): string {
  return resolve(cwd.replace(/^~(?=$|\/)/, homedir()));
}

export function assertProjectsCwd(cwd: string): string {
  const raw = expandCwd(cwd);
  if (!existsSync(raw) || !statSync(raw).isDirectory()) throw new Error(`cwd does not exist: ${raw}`);
  const resolved = resolve(raw);
  const root = projectsDir();
  if (resolved !== root && !resolved.startsWith(root + sep)) throw new Error(`REFUSED: cwd must be under ${root}`);
  return resolved;
}

/** Missing or blank cwd uses FEED_PROJECTS_DIR (default ~/projects). */
export function resolveAgentCwd(cwd: string | undefined): string {
  const raw = (cwd ?? "").trim();
  if (!raw) {
    const root = projectsDir();
    if (!existsSync(root) || !statSync(root).isDirectory()) {
      throw new Error(`FEED_PROJECTS_DIR does not exist: ${root}. Create it, or set a working folder on the agent under that directory.`);
    }
    return assertProjectsCwd(root);
  }
  return assertProjectsCwd(raw);
}

/** Claude Code's first-run folder trust prompt. Never auto-accept it. */
export function isTrustFolderPrompt(screen: string): boolean {
  return /Yes, I trust this folder/i.test(screen);
}

export function blockedStartupReason(opts: { handle: string; cwd?: string; screen: string; userName: string }): string {
  if (isTrustFolderPrompt(opts.screen)) {
    const where = opts.cwd ? ` ${opts.cwd}` : "";
    return `Claude is asking to trust the folder${where} once. Attach with: hc attach ${opts.handle} and choose "Yes, I trust this folder". Later launches in this folder will start on their own.`;
  }
  return `hc terminal @${opts.handle} is blocked; ${opts.userName} can attach with: hc attach ${opts.handle}`;
}

export type HcStatus = "idle" | "working" | "done" | "blocked" | "error" | "offline";

const HC_STATUS_WORDS = new Set<HcStatus>(["idle", "working", "done", "blocked", "error", "offline"]);

/** Normalize hc's status field: a string, or a 7501 record `{ state, app, kind, ... }`. */
export function parseHcStatus(raw: unknown): HcStatus | null {
  if (typeof raw === "string") return HC_STATUS_WORDS.has(raw as HcStatus) ? (raw as HcStatus) : null;
  if (raw && typeof raw === "object") {
    const rec = raw as { state?: unknown; kind?: unknown };
    if (rec.kind === "permission" || rec.kind === "question" || rec.kind === "auth") return "blocked";
    if (typeof rec.state === "string" && HC_STATUS_WORDS.has(rec.state as HcStatus)) return rec.state as HcStatus;
  }
  return null;
}

/** Keys that clear a known unattended agent dialog, or null if the screen is not one. Never auto-trust hooks or persist tool approvals. */
export function keysForStartupDialog(screen: string): string[] | null {
  if (/Hooks need review/i.test(screen) && /Continue without trusting/i.test(screen)) {
    return ["down", "down", "enter"];
  }
  // agy/Gemini: allow only our feed CLI, and only for this conversation (option 2, not "Persist to settings.json").
  if (
    /Run this command\?/i.test(screen) &&
    /agent-feed\/bin\/feed/.test(screen) &&
    /always allow in this conversation/i.test(screen)
  ) {
    return ["down", "enter"];
  }
  return null;
}

export interface HcTerminal {
  readonly address: string;
  readonly name: string | null;
  readonly state: string;
  readonly status: HcStatus | null;
  readonly cwd?: string;
  readonly agent?: string;
}

function asTerminal(json: Record<string, unknown> | null, fallbackName: string): HcTerminal | null {
  if (!json) return null;
  const t = (json.terminal ?? json) as Record<string, unknown>;
  const address = typeof t.address === "string" ? t.address : null;
  if (!address) return null;
  const state = typeof t.state === "string" ? t.state : "unknown";
  const status = parseHcStatus(t.status);
  const statusRec = t.status && typeof t.status === "object" ? (t.status as { app?: unknown }) : null;
  const name = typeof t.name === "string" ? t.name : fallbackName;
  const agent =
    typeof t.agent === "string" ? t.agent : typeof statusRec?.app === "string" ? statusRec.app : undefined;
  return {
    address,
    name,
    state,
    status: state === "finished" ? "done" : status,
    cwd: typeof t.cwd === "string" ? t.cwd : undefined,
    agent,
  };
}

export async function hcGet(name: string): Promise<HcTerminal | null> {
  const r = await hc(["get", name], { timeoutMs: 15_000 });
  if (r.code !== 0) {
    if (r.stderr.includes("not_found") || r.stdout.includes("not_found") || r.code === 3) return null;
    throw new Error(`hc get ${name} failed: ${(r.stderr || r.stdout).trim().slice(0, 400)}`);
  }
  return asTerminal(r.json, name);
}

export async function hcLs(): Promise<HcTerminal[]> {
  const r = await hc(["ls"], { timeoutMs: 15_000 });
  if (r.code !== 0) throw new Error(`hc ls failed: ${(r.stderr || r.stdout).trim().slice(0, 400)}`);
  const list = (r.json?.terminals ?? []) as Array<Record<string, unknown>>;
  return list.map((t) => asTerminal({ terminal: t }, String(t.name ?? t.address ?? ""))).filter((t): t is HcTerminal => t !== null);
}

export interface HcRunOpts {
  name: string;
  cwd: string;
  argv: ReadonlyArray<string>;
  timeoutMs?: number;
}

export async function hcRun(opts: HcRunOpts): Promise<HcTerminal> {
  const cwd = assertProjectsCwd(opts.cwd);
  const existing = await hcGet(opts.name);
  if (existing && existing.state === "live") return existing;
  const r = await hc(
    [
      "run",
      "--bg",
      "--name",
      opts.name,
      "--cwd",
      cwd,
      "--no-parent",
      "--outlive-parent",
      "--label",
      "feed=agent-feed",
      "--label",
      `handle=${opts.name}`,
      "--",
      ...opts.argv,
    ],
    { timeoutMs: opts.timeoutMs ?? 30_000 },
  );
  if (r.code !== 0) {
    throw new Error(`hc run ${opts.name} failed: ${(r.stderr || r.stdout).trim().slice(0, 800)}`);
  }
  const term = (await hcGet(opts.name)) ?? asTerminal(r.json, opts.name);
  if (!term) throw new Error(`hc run ${opts.name} started but the terminal was not found`);
  return term;
}

export async function hcReadScreen(name: string, lines = 30): Promise<string> {
  const r = await hc(["read", "--lines", String(lines), name], { timeoutMs: 10_000 });
  if (r.json && typeof r.json.text === "string") return r.json.text;
  return r.stdout;
}

export async function hcKeys(name: string, keys: ReadonlyArray<string>): Promise<void> {
  const r = await hc(["keys", name, ...keys], { timeoutMs: 10_000 });
  if (r.code !== 0) throw new Error(`hc keys ${name} failed: ${(r.stderr || r.stdout).trim().slice(0, 400)}`);
}

export async function hcSend(name: string, text: string, opts: { wait?: boolean; timeoutMs?: number } = {}): Promise<void> {
  const args = ["send", name, text];
  if (opts.wait) args.push("--wait", "--timeout", String(Math.round((opts.timeoutMs ?? 180_000) / 1000)));
  const r = await hc(args, { timeoutMs: (opts.timeoutMs ?? 180_000) + 10_000 });
  if (r.code !== 0) throw new Error(`hc send ${name} failed: ${(r.stderr || r.stdout).trim().slice(0, 800)}`);
}

export async function hcWaitReady(name: string, timeoutMs = 60_000): Promise<HcTerminal> {
  const deadline = Date.now() + timeoutMs;
  let dismissed = 0;
  while (Date.now() < deadline) {
    const t = await hcGet(name);
    if (t && t.state === "live" && dismissed < 4) {
      const screen = await hcReadScreen(name).catch(() => "");
      const keys = keysForStartupDialog(screen);
      if (keys) {
        await hcKeys(name, keys).catch(() => {});
        dismissed += 1;
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
    }
    if (t && t.state === "live" && t.status) return t;
    if (t && (t.status === "blocked" || t.status === "error")) return t;
    const remaining = Math.max(1, Math.round((deadline - Date.now()) / 1000));
    await hc(["wait", name, "--timeout", String(Math.min(15, remaining))], { timeoutMs: 20_000 }).catch(() => {});
    const again = await hcGet(name);
    if (again && again.state === "live" && again.status) return again;
  }
  const last = await hcGet(name);
  if (last) return last;
  throw new Error(`hc terminal ${name} did not become ready`);
}

export async function hcKillOwned(name: string): Promise<void> {
  const t = await hcGet(name);
  if (!t) return;
  await hc(["kill", name], { timeoutMs: 15_000 });
  await hc(["rm", name], { timeoutMs: 15_000 });
}

export function kindCommand(agent: ConfiguredAgent, task: string, env: { feedAs: string; feedUrl: string; path: string }): string[] {
  const envPrefix = [
    "env",
    "-u",
    "ANTHROPIC_API_KEY",
    "-u",
    "ANTHROPIC_AUTH_TOKEN",
    "-u",
    "OPENAI_API_KEY",
    "-u",
    "XAI_API_KEY",
    "-u",
    "OPENROUTER_API_KEY",
    `FEED_AS=${agent.handle}`,
    `FEED_URL=${env.feedUrl}`,
    `PATH=${env.path}`,
  ];
  const model = agent.model.trim();
  const kind: AgentKind = agent.kind;
  const yolo = isUnattended();
  if (kind === "claude") {
    const bin = process.env.FEED_CLAUDE_BIN ?? herdrBins().claude;
    return [
      ...envPrefix,
      bin,
      "--model",
      model || "sonnet",
      "--effort",
      "medium",
      ...(yolo ? ["--dangerously-skip-permissions"] : []),
      task,
    ];
  }
  if (kind === "grok") {
    const bin = resolveCliBin("FEED_GROK_BIN", "grok");
    return [
      ...envPrefix,
      bin,
      "-m",
      model || "grok-4.6",
      "--effort",
      "high",
      ...(yolo ? ["--always-approve"] : []),
      task,
    ];
  }
  if (kind === "codex") {
    const bin = resolveCliBin("FEED_CODEX_BIN", "codex");
    const args = [...envPrefix, bin, "--no-daemon"];
    if (yolo) args.push("--dangerously-bypass-approvals-and-sandbox");
    if (model) args.push("-m", model);
    args.push(task);
    return args;
  }
  const bin = resolveCliBin("FEED_AGY_BIN", "agy");
  const agyModel = normalizeAgyModel(model);
  return [
    ...envPrefix,
    bin,
    ...(yolo ? ["--dangerously-skip-permissions"] : []),
    ...(agyModel ? ["--model", agyModel] : []),
    "--prompt-interactive",
    task,
  ];
}
