import { listenForStop } from "./turn-control.ts";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { resolve, sep } from "node:path";
import { realpathSync } from "node:fs";
import type { AgentKind } from "../src/shared/agents.ts";
import { USER_HANDLE, USER_NAME } from "../src/shared/api.ts";
import type { AgentSession, SessionTurn } from "../src/shared/sessions.ts";
import { runClaude } from "./claude.ts";
import { FEED_BIN, stateDir, guardCli, isUnattended, projectsDir, REPO, resolveCliBin, scrubbedEnv } from "./herdr.ts";
import { normalizeAgyModel } from "../server/models.ts";

export interface SessionTurnRequest {
  readonly signal?: AbortSignal;
  readonly kind: AgentKind;
  readonly model: string;
  readonly prompt: string;
  readonly feedAs: string;
  readonly feedUrl: string;
  readonly cwd?: string;
  readonly allowedTools?: ReadonlyArray<string>;
  readonly resumeId?: string | null;
  readonly timeoutMs?: number;
  /** Extra env for the child, applied after key scrubbing (e.g. FEED_WORKER). */
  readonly extraEnv?: Readonly<Record<string, string>>;
  /**
   * Run inside a tree someone else is using, so never with skip-permissions / sandbox bypass.
   * "read-only": inspect only. "workspace": edit files and run build/test commands. Only claude and codex can be confined; other kinds are refused.
   */
  readonly privatePoolTree?: string;
  readonly confine?: "read-only" | "workspace";
}

const READ_TOOLS: ReadonlyArray<string> = [
  "Read",
  "Grep",
  "Glob",
  "Bash(git log:*)",
  "Bash(git diff:*)",
  "Bash(git show:*)",
  "Bash(git status:*)",
  "Bash(git blame:*)",
  "Bash(git ls-files:*)",
  "Bash(ls:*)",
  `Bash(${FEED_BIN} recall:*)`,
  `Bash(${FEED_BIN} thread:*)`,
  `Bash(${FEED_BIN} show:*)`,
];
/** Claude tool sets for confined runs. Anything not listed is denied in headless mode. */
export const READ_ONLY_TOOLS: ReadonlyArray<string> = READ_TOOLS;
/**
 * git diff/log/show take --output=<path>, which writes a file. Git accepts unambiguous abbreviations (--out=), so deny anything starting --o.
 * Deny rules beat allow rules.
 */
export const READ_ONLY_DENY: ReadonlyArray<string> = ["Bash(git diff*--o*)", "Bash(git log*--o*)", "Bash(git show*--o*)"];
/**
 * Claude's workspace allowlist (node:*, npx:*, pnpm:*, npm:*) is a prompt-level permission list, not an OS sandbox.
 * node and npx can run arbitrary code with the user's file access, so workspace runs rely on an isolated worktree, not on these rules.
 */
export const WORKSPACE_TOOLS: ReadonlyArray<string> = [...READ_TOOLS, "Edit", "Write", "Bash(node:*)", "Bash(npm:*)", "Bash(pnpm:*)", "Bash(npx:*)", "Bash(tsc:*)"];

const refusedTurn = (error: string): SessionTurnResult => ({ ok: false, refused: true, code: 64, result: "", error, sessionId: null });

export interface SessionTurnResult {
  readonly cancelled?: boolean;
  readonly ok: boolean;
  readonly refused: boolean;
  readonly code: number | null;
  readonly result: string;
  readonly error: string;
  readonly sessionId: string | null;
}

function spawnCollect(
  bin: string,
  args: ReadonlyArray<string>,
  opts: { signal?: AbortSignal; cwd: string; env: NodeJS.ProcessEnv; stdin?: string; timeoutMs: number },
): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean; spawnError?: string }> {
  if (opts.signal?.aborted) return Promise.resolve({ code: null, stdout: "", stderr: "Interrupted", timedOut: false });
  return new Promise((res) => {
    const child = spawn(bin, args, { cwd: opts.cwd, env: opts.env, stdio: ["pipe", "pipe", "pipe"] });
    listenForStop(child, opts.signal);
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5000).unref();
    }, opts.timeoutMs);
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", (e) => {
      clearTimeout(timer);
      res({ code: null, stdout, stderr, timedOut, spawnError: e.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      res({ code, stdout, stderr, timedOut });
    });
    if (opts.stdin !== undefined) child.stdin.end(opts.stdin);
    else child.stdin.end();
  });
}

function parseCodexJsonl(stdout: string): { sessionId: string | null; result: string; isError: boolean; error: string } {
  let sessionId: string | null = null;
  let lastText = "";
  let isError = false;
  let error = "";
  for (const raw of stdout.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("{")) continue;
    try {
      const ev = JSON.parse(line) as Record<string, unknown>;
      if (typeof ev.thread_id === "string" && ev.thread_id) sessionId = ev.thread_id;
      if (typeof ev.session_id === "string" && ev.session_id) sessionId = ev.session_id;
      const item = ev.item as Record<string, unknown> | undefined;
      if (item && (item.type === "agent_message" || item.type === "assistant_message" || item.role === "assistant")) {
        if (typeof item.text === "string" && item.text.trim()) lastText = item.text.trim();
        else if (typeof item.content === "string" && item.content.trim()) lastText = item.content.trim();
      }
      if (typeof ev.result === "string" && ev.result.trim()) lastText = ev.result.trim();
      if (typeof ev.message === "string" && ev.type === "error") {
        isError = true;
        error = ev.message;
      }
      if (ev.type === "turn.failed") {
        isError = true;
        const errObj = ev.error as { message?: string } | undefined;
        if (errObj?.message) error = errObj.message;
      }
    } catch {
      // ignore non-JSON progress lines
    }
  }
  return { sessionId, result: lastText || stdout.trim(), isError, error };
}

function agentEnv(req: SessionTurnRequest): NodeJS.ProcessEnv {
  return scrubbedEnv({
    FEED_AS: req.feedAs,
    FEED_USER: USER_HANDLE,
    FEED_URL: req.feedUrl,
    PATH: `${resolve(REPO, "bin")}:${resolve(homedir(), ".local/bin")}:${process.env.PATH ?? ""}`,
    ...(req.extraEnv ?? {}),
  });
}

async function runCodexTurn(req: SessionTurnRequest): Promise<SessionTurnResult> {
  const bin = resolveCliBin("FEED_CODEX_BIN", "codex");
  const model = req.model.trim();
  const g = await guardCli("codex", model, bin);
  if (g.code !== 0) return refusedTurn((g.stderr || g.stdout).trim());
  const yolo = isUnattended() && !req.confine;
  const common = [
    "--json",
    "--skip-git-repo-check",
    ...(req.confine ? ["-s", req.confine === "read-only" ? "read-only" : "workspace-write"] : yolo ? ["--dangerously-bypass-approvals-and-sandbox"] : []),
    ...(model ? ["-m", model] : []),
    "-",
  ];
  const args = req.resumeId ? ["exec", "resume", req.resumeId, ...common] : ["exec", ...common];
  const r = await spawnCollect(bin, args, {
    cwd: req.cwd ?? projectsDir(),
    env: agentEnv(req),
    stdin: req.prompt,
    signal: req.signal,
    timeoutMs: req.timeoutMs ?? 10 * 60_000,
  });
  if (r.spawnError) return { ok: false, refused: false, code: null, result: "", error: r.spawnError, sessionId: null };
  const parsed = parseCodexJsonl(r.stdout);
  const ok = r.code === 0 && !r.timedOut && !parsed.isError;
  return {
    ok,
    refused: false,
    code: r.code,
    result: parsed.result,
    error: r.timedOut ? "timed out" : (parsed.error || r.stderr.trim()).slice(-2000),
    sessionId: parsed.sessionId ?? req.resumeId ?? null,
  };
}

// Grok and agy may use their own sandbox modes only inside a dispatcher-created worktree.
function privatePoolJob(req: SessionTurnRequest): boolean {
  const id = req.extraEnv?.FEED_WORKER_ID;
  if (!id || !/^[0-9a-f]{6}$/.test(id) || req.feedAs !== "dispatcher~" + id || !req.cwd || !req.privatePoolTree) return false;
  const expected = resolve(stateDir(), "workers", id, "tree");
  if (req.privatePoolTree !== expected) return false;
  try {
    const tree = realpathSync(expected);
    const cwd = realpathSync(req.cwd);
    return tree === resolve(realpathSync(stateDir()), "workers", id, "tree") && (cwd === tree || cwd.startsWith(tree + sep));
  } catch { return false; }
}

async function runGrokTurn(req: SessionTurnRequest): Promise<SessionTurnResult> {
  const model = req.model.trim() || "grok-4.6";
  if (req.confine && !privatePoolJob(req)) return refusedTurn(`grok cannot be confined to a ${req.confine} run; refusing to run it in a live tree`);
  const bin = resolveCliBin("FEED_GROK_BIN", "grok");
  const g = await guardCli("grok", model, bin);
  if (g.code !== 0) {
    return { ok: false, refused: true, code: g.code, result: "", error: (g.stderr || g.stdout).trim(), sessionId: null };
  }
  const args = ["-p", "-m", model, "--effort", "high", ...(req.confine
    ? ["--sandbox", "enabled", "--permission-mode", req.confine === "read-only" ? "plan" : "acceptEdits"]
    : isUnattended() ? ["--always-approve"] : []), req.prompt];
  const r = await spawnCollect(bin, args, {
    cwd: req.cwd ?? projectsDir(),
    env: agentEnv(req),
    signal: req.signal,
    timeoutMs: req.timeoutMs ?? 10 * 60_000,
  });
  if (r.spawnError) return { ok: false, refused: false, code: null, result: "", error: r.spawnError, sessionId: null };
  const ok = r.code === 0 && !r.timedOut;
  return {
    ok,
    refused: false,
    code: r.code,
    result: r.stdout.trim(),
    error: r.timedOut ? "timed out" : r.stderr.trim().slice(-2000),
    sessionId: null,
  };
}

function parseAgyJson(stdout: string): { sessionId: string | null; result: string; isError: boolean; error: string } {
  const trimmed = stdout.trim();
  if (!trimmed) return { sessionId: null, result: "", isError: false, error: "" };
  try {
    const j = JSON.parse(trimmed) as { conversation_id?: string; response?: string; status?: string; error?: string };
    const sessionId = typeof j.conversation_id === "string" && j.conversation_id.trim() ? j.conversation_id.trim() : null;
    const result = typeof j.response === "string" ? j.response.trim() : "";
    const isError = typeof j.status === "string" && j.status.toUpperCase() !== "SUCCESS";
    const error = typeof j.error === "string" ? j.error : "";
    return { sessionId, result, isError, error };
  } catch {
    return { sessionId: null, result: trimmed, isError: false, error: "" };
  }
}

async function runAgyTurn(req: SessionTurnRequest): Promise<SessionTurnResult> {
  const bin = resolveCliBin("FEED_AGY_BIN", "agy");
  const model = normalizeAgyModel(req.model);
  if (req.confine && !privatePoolJob(req)) return refusedTurn(`agy cannot be confined to a ${req.confine} run; refusing to run it in a live tree`);
  const g = await guardCli("agy", model, bin);
  if (g.code !== 0) return refusedTurn((g.stderr || g.stdout).trim());
  const args = [
    "--output-format",
    "json",
    ...(req.confine
      ? ["--sandbox", "--mode", req.confine === "read-only" ? "plan" : "accept-edits"]
      : isUnattended() ? ["--dangerously-skip-permissions"] : []),
    ...(model ? ["--model", model] : []),
    ...(req.resumeId ? ["--resume", req.resumeId] : []),
    "-p",
    req.prompt,
  ];
  const r = await spawnCollect(bin, args, {
    cwd: req.cwd ?? projectsDir(),
    env: agentEnv(req),
    signal: req.signal,
    timeoutMs: req.timeoutMs ?? 10 * 60_000,
  });
  if (r.spawnError) return { ok: false, refused: false, code: null, result: "", error: r.spawnError, sessionId: null };
  const parsed = parseAgyJson(r.stdout);
  const ok = r.code === 0 && !r.timedOut && !parsed.isError;
  return {
    ok,
    refused: false,
    code: r.code,
    result: parsed.result,
    error: r.timedOut ? "timed out" : (parsed.error || r.stderr.trim()).slice(-2000),
    sessionId: parsed.sessionId ?? req.resumeId ?? null,
  };
}

/** Provider-agnostic headless session turn runner. Automatically retries fresh if a stale `--resume` ID fails. */
export async function runSessionTurn(req: SessionTurnRequest): Promise<SessionTurnResult> {
  const exec = async (resumeId: string | null): Promise<SessionTurnResult> => {
    if (req.kind !== "claude" && req.kind !== "codex" && req.kind !== "grok" && req.kind !== "agy") {
      return refusedTurn(`kind '${String(req.kind)}' has no model guard and will not be launched`);
    }
    if (req.kind === "claude") {
      const r = await runClaude({
        signal: req.signal,
        model: req.model.trim() || "opus",
        prompt: req.prompt,
        ...(req.confine === "read-only" ? { disallowedTools: READ_ONLY_DENY } : {}),
        ...(req.confine ? { allowedTools: req.confine === "read-only" ? READ_ONLY_TOOLS : WORKSPACE_TOOLS } : req.allowedTools ? { allowedTools: req.allowedTools } : {}),
        feedAs: req.feedAs,
        feedUrl: req.feedUrl,
        ...(req.timeoutMs !== undefined ? { timeoutMs: req.timeoutMs } : {}),
        ...(req.cwd ? { cwd: req.cwd } : {}),
        ...(resumeId ? { resumeId } : {}),
        ...(req.extraEnv ? { extraEnv: { ...req.extraEnv } } : {}),
      });
      return {
        ok: r.ok,
        refused: r.refused,
        code: r.code,
        result: r.result,
        error: r.error,
        sessionId: r.sessionId ?? resumeId ?? null,
      };
    }
    if (req.kind === "codex") return runCodexTurn({ ...req, resumeId });
    if (req.kind === "grok") return runGrokTurn({ ...req, resumeId: null });
    return runAgyTurn({ ...req, resumeId });
  };

  const first = await exec(req.resumeId ?? null);
  if (!req.signal?.aborted && !first.ok && !first.refused && req.resumeId && /session.*(?:not found|expired|invalid)|no (?:conversation|session)|invalid.*session/i.test(first.error)) {
    // Stale/expired native CLI session: retry cleanly without --resume so feed-managed context carries continuity.
    return exec(null);
  }
  return first;
}

/** Format persistent session summary & recent chat turns for prompt injection. */
export function formatSessionContext(session: AgentSession, turns: ReadonlyArray<SessionTurn>, maxTurns = 8): string {
  const parts: string[] = [];
  if (session.summary.trim()) {
    parts.push(`Conversation summary (${session.turns} prior turns):\n${session.summary.trim()}`);
  }
  const recent = turns.slice(-maxTurns);
  if (recent.length) {
    const lines = recent.map((t) => {
      const who = t.role === "user" ? USER_NAME : t.role === "assistant" ? `@${session.handle}` : "system";
      const snippet = t.content.replace(/\s+/g, " ").trim().slice(0, 320);
      return `- ${who}${t.postId ? ` [${t.postId}]` : ""}: ${snippet}`;
    });
    parts.push(`Recent persistent chat history:\n${lines.join("\n")}`);
  }
  return parts.join("\n\n");
}
