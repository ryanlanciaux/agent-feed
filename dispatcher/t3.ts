import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { spawn } from "node:child_process";
import { Schema } from "effect";
import type { ConfiguredAgent } from "../src/shared/agents.ts";
import { scrubbedEnv, stateDir } from "./herdr.ts";

export const t3Bin = () => process.env.FEED_T3_BIN ?? resolve(homedir(), ".local/bin/t3");

/** Statuses after which a run will not change again. `waiting` is not terminal: it needs a human. */
export const TERMINAL_RUN_STATUSES = new Set(["completed", "failed", "cancelled", "interrupted", "rolled_back"]);
export const ACTIVE_RUN_STATUSES = new Set(["preparing", "queued", "starting", "running"]);

const NullableString = Schema.NullOr(Schema.String);

export const T3StartResult = Schema.Struct({
  threadId: Schema.String,
  projectId: Schema.String,
  runId: NullableString,
});
export type T3StartResult = typeof T3StartResult.Type;

export const T3SendResult = Schema.Struct({
  threadId: Schema.String,
  link: Schema.optionalKey(Schema.String),
  runId: Schema.optionalKey(NullableString),
  status: Schema.optionalKey(Schema.String),
  delivery: Schema.optionalKey(Schema.String),
});
export type T3SendResult = typeof T3SendResult.Type;

export const T3Thread = Schema.Struct({
  threadId: Schema.String,
  projectId: Schema.String,
  title: Schema.String,
  link: Schema.String,
  /** idle, or a run status (preparing, queued, starting, running, waiting, completed, interrupted, failed, cancelled, rolled_back). Kept a string so a newer server's status does not break parsing. */
  status: Schema.String,
  latestRunId: NullableString,
  activeRunId: Schema.optionalKey(NullableString),
  providerInstanceId: Schema.String,
  model: Schema.String,
  runtimeMode: Schema.optionalKey(Schema.String),
  pendingRequestCount: Schema.optionalKey(Schema.Number),
  worktreePath: Schema.optionalKey(NullableString),
  updatedAt: Schema.String,
});
export type T3Thread = typeof T3Thread.Type;

export const T3Message = Schema.Struct({
  role: Schema.String,
  runId: Schema.optionalKey(NullableString),
  text: Schema.String,
});

export const T3ShowResult = Schema.Struct({
  thread: T3Thread,
  messages: Schema.Array(T3Message),
  error: Schema.optionalKey(Schema.Unknown),
});
export type T3ShowResult = typeof T3ShowResult.Type;

export class T3Error extends Error {
  /** unreachable: no server or it refused the connection; the caller should fall back to hc. */
  readonly unreachable: boolean;
  constructor(message: string, unreachable = false) {
    super(message);
    this.unreachable = unreachable;
  }
}

function lastJsonLine(stdout: string): unknown {
  const lines = stdout.trim().split("\n").reverse();
  for (const l of lines) {
    const t = l.trim();
    if (t.startsWith("{") || t.startsWith("[")) {
      try {
        return JSON.parse(t) as unknown;
      } catch {}
    }
  }
  const whole = stdout.trim();
  if (whole.startsWith("{")) return JSON.parse(whole) as unknown;
  throw new Error("no JSON in output");
}

export function decodeT3<S extends Schema.Decoder<unknown>>(schema: S, stdout: string, what: string): S["Type"] {
  let raw: unknown;
  try {
    raw = lastJsonLine(stdout);
  } catch {
    throw new T3Error(`t3 ${what}: expected JSON, got: ${stdout.trim().slice(0, 300) || "(empty)"}`);
  }
  try {
    return Schema.decodeUnknownSync(schema)(raw);
  } catch (e) {
    throw new T3Error(`t3 ${what}: unexpected JSON shape: ${e instanceof Error ? e.message.slice(0, 300) : String(e)}`);
  }
}

const UNREACHABLE_RE = /No running T3 Code server|Could not reach the T3 Code server|ECONNREFUSED|ENOENT|not found: .*t3/i;

/** First meaningful line of the CLI's error output (it prints stack traces for some failures). */
export function t3ErrorText(stderr: string, stdout = ""): string {
  const text = `${stderr}\n${stdout}`.split("\n").map((l) => l.trim()).filter(Boolean);
  const line = text.find((l) => !l.startsWith("at ")) ?? "t3 failed";
  return line.replace(/^\[[0-9:.]+\]\s*ERROR\s*\(#\d+\):\s*/, "").slice(0, 400);
}

export interface T3Exec {
  (args: ReadonlyArray<string>, opts?: { input?: string; timeoutMs?: number }): Promise<{ code: number; stdout: string; stderr: string }>;
}

/** Runs the t3 CLI with API keys scrubbed, optional stdin. */
export const execT3: T3Exec = (args, opts = {}) =>
  new Promise((res) => {
    const child = spawn(t3Bin(), [...args], { env: scrubbedEnv(), stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGTERM"), opts.timeoutMs ?? 60_000);
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", (e) => {
      clearTimeout(timer);
      res({ code: 127, stdout, stderr: `${stderr}\n${e.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      res({ code: code ?? 1, stdout, stderr });
    });
    child.stdin.end(opts.input ?? "");
  });

/** Origin of the local T3 web UI, used to rewrite the CLI's app.t3.codes links. */
export function t3WebOrigin(): string | null {
  if (process.env.FEED_T3_WEB_URL) return process.env.FEED_T3_WEB_URL.replace(/\/+$/, "");
  const home = process.env.T3CODE_HOME ?? resolve(homedir(), ".t3");
  try {
    const s = JSON.parse(readFileSync(resolve(home, "userdata/server-runtime.json"), "utf8")) as { origin?: unknown };
    return typeof s.origin === "string" ? s.origin.replace(/\/+$/, "") : null;
  } catch {
    return null;
  }
}

/** The thread link the server prints points at the hosted app; the running server serves the same /threads/<env>/<thread> route. */
export function localThreadUrl(link: string, origin: string | null = t3WebOrigin()): string {
  if (!origin) return link;
  try {
    const u = new URL(link);
    return `${origin}${u.pathname}${u.search}`;
  } catch {
    return link;
  }
}

/** agents.json model -> T3 provider instance and model slug. agy has no T3 provider. */
export function t3ModelSelection(agent: ConfiguredAgent, codexDefault: () => string = codexDefaultModel): { provider: string; model: string } | null {
  const m = agent.model.trim();
  if (agent.kind === "claude") {
    const map: Record<string, string> = { opus: "claude-opus-5-5", sonnet: "claude-sonnet-5-5", fable: "claude-fable-5-2" };
    return { provider: "claudeAgent", model: map[m] ?? (m || "claude-sonnet-5-5") };
  }
  if (agent.kind === "grok") return { provider: "grok", model: m || "grok-4.6" };
  if (agent.kind === "codex") return { provider: "codex", model: m || codexDefault() };
  return null;
}

/** Codex's own default model from ~/.codex/config.toml, so "default" means the same thing it does in codex. */
export function codexDefaultModel(): string {
  try {
    const text = readFileSync(resolve(process.env.CODEX_HOME ?? resolve(homedir(), ".codex"), "config.toml"), "utf8");
    const m = /^\s*model\s*=\s*"([^"]+)"/m.exec(text);
    if (m) return m[1]!;
  } catch {}
  return "gpt-6.2-sol";
}

interface ProjectsFile {
  projects: Record<string, { added: boolean; projectId: string | null; at: string }>;
}

const projectsPath = () => resolve(stateDir(), "t3-projects.json");

export function loadT3Projects(): ProjectsFile {
  try {
    const p = JSON.parse(readFileSync(projectsPath(), "utf8")) as ProjectsFile;
    if (p && typeof p.projects === "object") return p;
  } catch {}
  return { projects: {} };
}

function saveT3Projects(p: ProjectsFile): void {
  const path = projectsPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.${process.pid}.tmp`, JSON.stringify(p, null, 2));
  renameSync(`${path}.${process.pid}.tmp`, path);
}

export class T3Cli {
  readonly exec: T3Exec;
  constructor(exec: T3Exec = execT3) {
    this.exec = exec;
  }

  private fail(what: string, r: { code: number; stdout: string; stderr: string }): never {
    const text = t3ErrorText(r.stderr, r.stdout);
    throw new T3Error(`t3 ${what} failed (exit ${r.code}): ${text}`, r.code === 127 || UNREACHABLE_RE.test(`${r.stderr}\n${r.stdout}`));
  }

  /** Registers `cwd` as a T3 project unless one already has exactly that root. Remembers what it added. */
  async ensureProject(cwd: string): Promise<{ added: boolean; projectId: string | null }> {
    const file = loadT3Projects();
    const hit = file.projects[cwd];
    if (hit) return hit;
    if (!existsSync(cwd)) throw new T3Error(`cwd does not exist: ${cwd}`);
    const r = await this.exec(["project", "add", "--title", basename(cwd) || cwd, cwd], { timeoutMs: 30_000 });
    let entry: { added: boolean; projectId: string | null; at: string };
    if (r.code === 0) {
      const m = /Added project (\S+)/.exec(r.stdout + r.stderr);
      entry = { added: true, projectId: m?.[1] ?? null, at: new Date().toISOString() };
    } else if (/ProjectAlreadyExists|already exists/i.test(r.stderr + r.stdout)) {
      entry = { added: false, projectId: null, at: new Date().toISOString() };
    } else this.fail("project add", r);
    const next = loadT3Projects();
    next.projects[cwd] = entry;
    saveT3Projects(next);
    return entry;
  }

  async start(opts: { cwd: string; title: string; provider: string; model: string; message: string }): Promise<T3StartResult> {
    const r = await this.exec(
      ["thread", "start", "--json", "--title", opts.title.slice(0, 80), "--provider", opts.provider, "--model", opts.model, opts.cwd, "-"],
      { input: opts.message, timeoutMs: 90_000 },
    );
    if (r.code !== 0) this.fail("thread start", r);
    return decodeT3(T3StartResult, r.stdout, "thread start");
  }

  async send(threadId: string, message: string): Promise<T3SendResult> {
    const r = await this.exec(["thread", "send", "--json", threadId, "-"], { input: message, timeoutMs: 60_000 });
    if (r.code !== 0) this.fail("thread send", r);
    return decodeT3(T3SendResult, r.stdout, "thread send");
  }

  async show(threadId: string, messages = 6): Promise<T3ShowResult> {
    const r = await this.exec(["thread", "show", "--json", "--messages", String(messages), threadId], { timeoutMs: 30_000 });
    if (r.code !== 0) this.fail("thread show", r);
    return decodeT3(T3ShowResult, r.stdout, "thread show");
  }
}

/** The last assistant message of a run (the agent's final words), or of the thread when the run is unknown. */
export function finalAssistantText(show: T3ShowResult, runId?: string | null): string {
  const msgs = show.messages.filter((m) => m.role === "assistant" && (!runId || !m.runId || m.runId === runId));
  return (msgs[msgs.length - 1]?.text ?? "").trim();
}

export type T3Phase = "active" | "waiting" | "done" | "failed" | "idle";

export function phaseOf(thread: T3Thread): T3Phase {
  const s = thread.status;
  if (s === "completed") return "done";
  if (TERMINAL_RUN_STATUSES.has(s)) return "failed";
  if (s === "waiting" || (thread.pendingRequestCount ?? 0) > 0) return "waiting";
  if (ACTIVE_RUN_STATUSES.has(s)) return "active";
  return "idle";
}
