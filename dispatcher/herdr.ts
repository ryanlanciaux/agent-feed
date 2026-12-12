import { mediaInstructions, todoInstructions } from "./client.ts";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, resolve, sep } from "node:path";
import { AGY_MODEL_RE, CLAUDE_MODELS, CODEX_MODELS, GROK_MODELS } from "../src/shared/agents.ts";
import { USER_HANDLE, USER_NAME } from "../src/shared/api.ts";
import { FeedClient } from "./client.ts";

export const REPO = resolve(import.meta.dirname, "..");
export const FEED_BIN = resolve(REPO, "bin/feed");
export const KEY_VARS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "XAI_API_KEY", "OPENROUTER_API_KEY"] as const;
export const SCRUB_VARS = [...KEY_VARS, "ANTHROPIC_BASE_URL"] as const;
export const NAME_RE = /^[a-z][a-z0-9-]{0,20}$/;
export const MODELS = ["sonnet", "opus"] as const;
export type SpawnModel = (typeof MODELS)[number];
const RESERVED = new Set([USER_HANDLE, "dispatcher", "scout"]);

export const bins = () => ({
  herdr: process.env.FEED_HERDR_BIN ?? resolve(homedir(), ".local/bin/herdr"),
  guard: process.env.FEED_GUARD_BIN ?? resolve(homedir(), ".local/bin/herdr-model-guard"),
  claude: process.env.FEED_CLAUDE_BIN ?? "claude",
});

/** Resolve a CLI binary: explicit env var > ~/.local/bin > /opt/homebrew/bin > PATH lookup. */
export function resolveCliBin(envVar: string, name: string): string {
  const fromEnv = process.env[envVar]?.trim();
  if (fromEnv) return fromEnv;
  const local = resolve(homedir(), ".local/bin", name);
  if (existsSync(local)) return local;
  if (name === "grok") {
    const installed = resolve(homedir(), ".grok/bin/grok");
    if (existsSync(installed)) return installed;
  }
  const brew = `/opt/homebrew/bin/${name}`;
  if (existsSync(brew)) return brew;
  return name;
}

/** Whether agents launch in unattended / full-access mode (default true; set FEED_UNATTENDED=0 to disable). */
export function isUnattended(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.FEED_UNATTENDED !== "0";
}

export function envInt(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return process.env[name] !== undefined && Number.isFinite(n) ? n : fallback;
}

export const stateDir = () => process.env.FEED_STATE_DIR ?? resolve(REPO, "data");
export const projectsDir = () => resolve((process.env.FEED_PROJECTS_DIR || "~/projects").replace(/^~(?=\/|$)/, homedir()));
export const workspaceLabel = () => process.env.FEED_HERDR_WORKSPACE ?? "agent-feed";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function run(cmd: string, args: ReadonlyArray<string>, opts: { timeoutMs?: number; env?: NodeJS.ProcessEnv; cwd?: string } = {}): Promise<RunResult> {
  return new Promise((res) => {
    execFile(
      cmd,
      args,
      { timeout: opts.timeoutMs ?? 60_000, maxBuffer: 32 * 1024 * 1024, env: opts.env ?? process.env, ...(opts.cwd ? { cwd: opts.cwd } : {}) },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0;
        res({ code, stdout: String(stdout), stderr: String(stderr) || (err && code !== 0 ? err.message : "") });
      },
    );
  });
}

export function scrubbedEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  for (const k of SCRUB_VARS) delete env[k];
  return env;
}

/** The exact command shape model-guard checks; the real launch must match it. */
export function guardArgv(model: string, claudeArgs: ReadonlyArray<string>): string[] {
  return ["launch", "claude", "env", ...KEY_VARS.flatMap((k) => ["-u", k]), "claude", "--model", model, ...claudeArgs];
}

// Only catalog IDs and explicit host additions extend the built-in guard. An external guard still has final say.
async function catalogAllows(kind: "claude" | "codex" | "grok" | "agy", model: string, bin?: string) {
  const { allowedCatalogModel } = await import("../server/models.ts");
  return allowedCatalogModel(kind, model, bin);
}

let warnedBuiltinGuard = false;

export async function guard(model: string, claudeArgs: ReadonlyArray<string>): Promise<RunResult> {
  const bin = bins().guard;
  const explicit = Boolean(process.env.FEED_GUARD_BIN);
  if (!explicit && !existsSync(bin)) {
    if (!warnedBuiltinGuard) {
      warnedBuiltinGuard = true;
      console.warn(`[guard] ${bin} not found; using built-in model allowlist (API keys are scrubbed from agent env)`);
    }
    const m = model.trim();
    if (!(CLAUDE_MODELS as ReadonlyArray<string>).includes(m) && !(await catalogAllows("claude", m))) {
      const msg = `BUILTIN_GUARD REFUSED: claude model '${m}' is not in allowlist (${CLAUDE_MODELS.join(", ")})`;
      console.error(`[guard] ${msg}`);
      return { code: 64, stdout: "", stderr: msg };
    }
    return { code: 0, stdout: "", stderr: "" };
  }
  const r = await run(bin, guardArgv(model, claudeArgs), { timeoutMs: 60_000 });
  if (r.code !== 0) console.error(`[guard] REFUSED (exit ${r.code}) model=${model}: ${(r.stderr || r.stdout).trim()}`);
  return r;
}

export async function guardGrok(model: string, cli?: string): Promise<RunResult> {
  const bin = bins().guard;
  const explicit = Boolean(process.env.FEED_GUARD_BIN);
  const m = model.trim() || "grok-4.6";
  if (!explicit && !existsSync(bin)) {
    if (!(GROK_MODELS as ReadonlyArray<string>).includes(m) && !(await catalogAllows("grok", m, cli))) {
      return { code: 64, stdout: "", stderr: `BUILTIN_GUARD REFUSED: grok model '${m}' not in allowlist (${GROK_MODELS.join(", ")})` };
    }
    return { code: 0, stdout: "", stderr: "" };
  }
  return run(bin, ["launch", "grok", "env", ...KEY_VARS.flatMap((k) => ["-u", k]), "grok", "-m", m], {
    timeoutMs: 60_000,
    env: scrubbedEnv(),
  });
}

/** Binary names the guarded kinds must launch. A path whose basename differs is a wrapper, and is refused. */
export const OFFICIAL_BINS = { codex: "codex", grok: "grok", agy: "agy" } as const;
export type GuardedCliKind = keyof typeof OFFICIAL_BINS;

const refusal = (msg: string): RunResult => ({ code: 64, stdout: "", stderr: `MODEL_GUARD REFUSED: ${msg}` });

/** null when `bin` is the official binary for the kind; otherwise the reason it is refused (wrappers and renamed shims). */
export function officialBinIssue(kind: GuardedCliKind, bin: string): string | null {
  const name = OFFICIAL_BINS[kind];
  return basename(bin) === name ? null : `${kind} must launch the official '${name}' binary, not '${bin}' (no wrappers)`;
}

/**
 * Guard for the kinds that have no dedicated function: codex and agy. Same shape as guard/guardGrok: the external herdr-model-guard when installed,
 * otherwise a built-in allowlist. Any kind this does not know is refused, so a new lane kind is never launched unguarded.
 */
export async function guardCli(kind: string, model: string, bin: string): Promise<RunResult> {
  if (kind !== "codex" && kind !== "agy" && kind !== "grok") return refusal(`kind '${kind}' has no model guard and will not be launched`);
  const wrapper = officialBinIssue(kind, bin);
  if (wrapper) return refusal(wrapper);
  const m = model.trim();
  const guardBin = bins().guard;
  if (!process.env.FEED_GUARD_BIN && !existsSync(guardBin)) {
    if (kind === "codex" && !(CODEX_MODELS as ReadonlyArray<string>).includes(m) && !(await catalogAllows("codex", m, bin))) return refusal(`codex model '${m}' not in allowlist (${CODEX_MODELS.filter(Boolean).join(", ")})`);
    if (kind === "agy" && m !== "" && !AGY_MODEL_RE.test(m) && !(await catalogAllows("agy", m, bin))) return refusal(`agy model '${m}' not allowed (CLI default, or a gemini-/claude- model)`);
    if (kind === "grok") return guardGrok(m, bin);
    return { code: 0, stdout: "", stderr: "" };
  }
  if (kind === "grok") return guardGrok(m, bin);
  return run(guardBin, ["launch", kind, "env", ...KEY_VARS.flatMap((k) => ["-u", k]), OFFICIAL_BINS[kind], ...(m ? [kind === "agy" ? "--model" : "-m", m] : [])], {
    timeoutMs: 60_000,
    env: scrubbedEnv(),
  });
}

export class HerdrError extends Error {
  readonly code: string | null;
  constructor(message: string, code: string | null = null) {
    super(message);
    this.code = code;
  }
}

export async function herdr(args: ReadonlyArray<string>, timeoutMs = 60_000): Promise<Record<string, unknown>> {
  const r = await run(bins().herdr, args, { timeoutMs });
  let data: Record<string, unknown> = {};
  try {
    data = r.stdout.trim() ? (JSON.parse(r.stdout) as Record<string, unknown>) : {};
  } catch {
    data = { text: r.stdout };
  }
  if (r.code !== 0) {
    const err = (data.error ?? parseJson(r.stderr)?.error ?? null) as { code?: string } | null;
    const code = err?.code ?? null;
    throw new HerdrError(describeHerdrCliError(args, r, code), code);
  }
  return data;
}

/** Turn a failed herdr CLI result into a message a person can act on. */
export function describeHerdrCliError(args: ReadonlyArray<string>, r: RunResult, code: string | null): string {
  const blob = `${r.stderr}\n${r.stdout}\n${code ?? ""}`;
  if (/server_not_running/i.test(blob)) {
    return `herdr server is not running. Start the herdr app (or its server), then create a workspace if you have not: herdr workspace create --label ${workspaceLabel()} --no-focus`;
  }
  return `herdr ${args.slice(0, 2).join(" ")} failed: ${(r.stderr || r.stdout).trim().slice(0, 800)}`;
}

function parseJson(text: string): Record<string, unknown> | null {
  try {
    return JSON.parse(text.trim()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

const result = (d: Record<string, unknown>) => (d.result ?? {}) as Record<string, unknown>;

export async function resolveWorkspace(label = workspaceLabel()): Promise<string> {
  const wss = (result(await herdr(["workspace", "list"])).workspaces ?? []) as Array<{ workspace_id: string; label: string }>;
  const w = wss.find((w) => w.label === label || w.workspace_id === label);
  if (!w) throw new HerdrError(`herdr workspace '${label}' not found. Create it with: herdr workspace create --label ${label} --no-focus (the herdr server must be running)`);
  return w.workspace_id;
}

/** idle|working|blocked|done|unknown, or null when herdr reports agent_not_found. Any other herdr failure throws. */
export async function agentStatus(herdrName: string): Promise<string | null> {
  try {
    const r = result(await herdr(["agent", "get", herdrName], 20_000));
    const a = (r.agent ?? r) as { agent_status?: string };
    return a.agent_status ?? "unknown";
  } catch (e) {
    if (e instanceof HerdrError && e.code === "agent_not_found") return null;
    throw e;
  }
}

export interface OwnedAgent {
  name: string;
  herdrName: string;
  paneId: string;
  tabId: string;
  workspaceId: string;
  parentId: string;
  model: SpawnModel;
  cwd: string;
  createdAt: string;
  lastActive: string;
  /** Absent on records written before T3 support: those are hc or herdr agents. */
  runtime?: "session" | "t3" | "hc";
  /** Persistent session DB id when runtime === "session". */
  sessionId?: string;
  /** True while a headless session turn is currently running. */
  sessionBusy?: boolean;
  sessionPid?: number;
  t3ThreadId?: string;
  t3Url?: string;
  t3ProjectId?: string;
  /** Set while a T3 run is in flight; cleared when the watcher sees it end. */
  t3RunId?: string | null;
  /** When the current step or turn started; the watcher posts a fallback reply only if the agent posted nothing since. */
  stepStartedAt?: string;
  planId?: string;
  stepIndex?: number;
  /** Feed the agent posts to; T3 prompts carry it because the thread's shell has no FEED_URL. */
  feedUrl?: string;
  /** The watcher already told the thread a T3 run is waiting for an answer. */
  waitingNotified?: boolean;
}

const registryPath = () => resolve(stateDir(), "owned-agents.json");

export function loadOwned(): Record<string, OwnedAgent> {
  try {
    return (JSON.parse(readFileSync(registryPath(), "utf8")) as { agents: Record<string, OwnedAgent> }).agents ?? {};
  } catch {
    return {};
  }
}

export function saveOwned(agents: Record<string, OwnedAgent>): void {
  const p = registryPath();
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ agents }, null, 2));
  renameSync(tmp, p);
}

export function updateOwned(fn: (a: Record<string, OwnedAgent>) => void): Record<string, OwnedAgent> {
  const a = loadOwned();
  fn(a);
  saveOwned(a);
  return a;
}

export interface SpawnRequest {
  name: string;
  parentId: string;
  task: string;
  model?: string;
  cwd?: string;
  feedUrl?: string;
}

export function validateSpawn(req: SpawnRequest): { name: string; model: SpawnModel; cwd: string; feedUrl: string } {
  const name = req.name.trim().toLowerCase();
  if (!NAME_RE.test(name)) throw new Error(`name must match ${NAME_RE.source}`);
  if (RESERVED.has(name)) throw new Error(`name '${name}' is reserved`);
  const model = (req.model ?? "sonnet").trim().toLowerCase();
  if (!(MODELS as ReadonlyArray<string>).includes(model)) throw new Error(`REFUSED: model '${model}' is not allowed (sonnet|opus only)`);
  const projects = projectsDir();
  const raw = (req.cwd ?? projects).replace(/^~(?=$|\/)/, homedir());
  if (!existsSync(raw) || !statSync(raw).isDirectory()) throw new Error(`cwd does not exist: ${raw}`);
  const cwd = realpathSync(raw);
  const root = realpathSync(projects);
  if (cwd !== root && !cwd.startsWith(root + sep)) throw new Error(`REFUSED: cwd must be under ${root}`);
  if (!req.task.trim()) throw new Error("task is empty");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(req.parentId)) throw new Error("invalid parent id");
  const feedUrl = (req.feedUrl ?? process.env.FEED_URL ?? "http://127.0.0.1:5361").replace(/\/+$/, "");
  if (!/^https?:\/\/[A-Za-z0-9.\-:[\]]+$/.test(feedUrl)) throw new Error(`invalid FEED_URL: ${feedUrl}`);
  return { name, model: model as SpawnModel, cwd, feedUrl };
}

export function subAgentPrompt(name: string, parentId: string, task: string): string {
  const f = FEED_BIN;
  return [
    `You are @${name}, a sub-agent in agent-feed, a Twitter-like feed where ${USER_NAME} reads agent output. The dispatcher spawned you from post ${parentId}.`,
    ``,
    `Task:`,
    task.trim(),
    ``,
    `Talk through the feed CLI (absolute path, your identity FEED_AS=${name} is already set):`,
    `- Read the thread for context: ${f} thread ${parentId}`,
    mediaInstructions, todoInstructions,
    `- Post progress and results as nested replies: ${f} reply ${parentId} "..."`,
    `- Proactive top-level update, only when it stands on its own: ${f} post "..."`,
    `- When done, post your result last: ${f} reply ${parentId} --final "..." (your pane is closed after this)`,
    `- If ${USER_NAME} replies to you, their message is forwarded here; answer with ${f} reply <their post id> "...".`,
    `Keep posts short and readable (a few lines, markdown ok). For long text, pipe it: echo "..." | ${f} reply ${parentId} -`,
  ].join("\n");
}

const SUB_ARGS = (model: string) => ["--model", model, "--effort", "medium", "--dangerously-skip-permissions"];

export async function spawnAgent(req: SpawnRequest, client = new FeedClient(req.feedUrl)): Promise<OwnedAgent> {
  const { name, model, cwd, feedUrl } = validateSpawn(req);
  const herdrName = `af-${name}`;
  const owned = loadOwned();
  if (owned[name]) throw new Error(`agent '${name}' is still live (owned); pick another name`);
  const max = envInt("FEED_MAX_AGENTS", 2);
  if (Object.keys(owned).length >= max)
    throw new Error(`${Object.keys(owned).length} sub-agents are already live (limit ${max}, FEED_MAX_AGENTS); wait for one to finish or answer yourself`);
  await client.thread(req.parentId);

  const g = await guard(model, SUB_ARGS(model).slice(2));
  if (g.code !== 0) throw new Error(`MODEL_GUARD REFUSED, not launching: ${(g.stderr || g.stdout).trim()}`);

  if ((await agentStatus(herdrName)) !== null) throw new Error(`herdr agent ${herdrName} already exists; pick another name`);
  const ws = await resolveWorkspace();
  const tab = result(await herdr(["tab", "create", "--workspace", ws, "--cwd", cwd, "--label", herdrName, "--no-focus"]));
  const tabId = (tab.tab as { tab_id?: string } | undefined)?.tab_id;
  const paneId = (tab.root_pane as { pane_id?: string } | undefined)?.pane_id;
  if (!tabId || !paneId) {
    if (tabId) await herdr(["tab", "close", tabId]).catch(() => {});
    throw new HerdrError(`herdr tab create returned an unexpected shape: ${JSON.stringify(tab).slice(0, 300)}`);
  }
  const now = new Date().toISOString();
  const rec: OwnedAgent = { name, herdrName, paneId, tabId, workspaceId: ws, parentId: req.parentId, model, cwd, createdAt: now, lastActive: now };
  updateOwned((a) => {
    a[name] = rec;
  });

  try {
    const binDir = resolve(REPO, "bin");
    await herdr([
      "pane",
      "run",
      paneId,
      `unset ${SCRUB_VARS.join(" ")}; export FEED_AS='${name}' FEED_URL='${feedUrl}' PATH='${binDir}':"$PATH"`,
    ]);
    await new Promise((r) => setTimeout(r, 500));
    await herdr(["agent", "start", herdrName, "--kind", "claude", "--pane", paneId, "--timeout", "60000", "--", ...SUB_ARGS(model)], 90_000);
    await client.patchAuthor(name, {
      status: "working",
      paneId,
      tabId,
      owned: true,
      model,
      bio: `Sub-agent (${model}) spawned by the dispatcher: ${req.task.trim().slice(0, 200)}`,
    });
    await herdr(["agent", "prompt", herdrName, subAgentPrompt(name, req.parentId, req.task)], 60_000);
  } catch (e) {
    console.error(`[spawn] ${name} failed after tab create, closing ${tabId}:`, e instanceof Error ? e.message : e);
    await herdr(["tab", "close", tabId]).catch(() => {});
    updateOwned((a) => {
      delete a[name];
    });
    await client.patchAuthor(name, { status: "offline", paneId: null, tabId: null, owned: false }).catch(() => {});
    throw e;
  }
  return rec;
}

/** Close a tab only if it is recorded in our owned registry. */
export async function closeOwned(name: string, client: FeedClient, status: "done" | "offline" = "done"): Promise<boolean> {
  const rec = loadOwned()[name];
  if (!rec) return false;
  try {
    await herdr(["tab", "close", rec.tabId]);
  } catch (e) {
    console.error(`[reaper] tab close ${rec.tabId} for ${name}:`, e instanceof Error ? e.message : e);
  }
  updateOwned((a) => {
    delete a[name];
  });
  await client.patchAuthor(name, { status, paneId: null, tabId: null }).catch((e: Error) => console.error("[reaper] patch", e.message));
  return true;
}
