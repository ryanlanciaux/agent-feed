import { USER_HANDLE } from "../src/shared/api.ts";
import { listenForStop } from "./turn-control.ts";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { bins, guard, projectsDir, REPO, scrubbedEnv } from "./herdr.ts";

export interface ClaudeRun {
  ok: boolean;
  refused: boolean;
  code: number | null;
  result: string;
  error: string;
  sessionId?: string | null;
}

export interface ClaudeOpts {
  signal?: AbortSignal;
  model: string;
  prompt: string;
  allowedTools?: ReadonlyArray<string>;
  /** Deny rules; they win over allowedTools. */
  disallowedTools?: ReadonlyArray<string>;
  feedAs: string;
  feedUrl: string;
  timeoutMs?: number;
  cwd?: string;
  resumeId?: string | null;
  /** Extra env for the child, applied after key scrubbing (e.g. FEED_WORKER). */
  extraEnv?: Record<string, string>;
}

/** Guard, then `claude -p` with keys scrubbed. A guard refusal returns refused=true without launching. */
export async function runClaude(o: ClaudeOpts): Promise<ClaudeRun> {
  const model = o.model.trim() || "opus";
  const baseFlags = [
    "-p",
    "--effort",
    "medium",
    "--output-format",
    "json",
    ...(o.allowedTools?.length ? ["--allowedTools", ...o.allowedTools] : ["--dangerously-skip-permissions"]),
    ...(o.disallowedTools?.length ? ["--disallowedTools", ...o.disallowedTools] : []),
  ];
  const g = await guard(model, baseFlags);
  if (g.code !== 0) return { ok: false, refused: true, code: g.code, result: "", error: (g.stderr || g.stdout).trim() };

  if (o.signal?.aborted) return { ok: false, refused: false, code: null, result: "", error: "Interrupted" };
  const flags = o.resumeId ? [...baseFlags, "--resume", o.resumeId] : baseFlags;
  const env = scrubbedEnv({
    FEED_AS: o.feedAs,
    FEED_USER: USER_HANDLE,
    FEED_URL: o.feedUrl,
    PATH: `${resolve(REPO, "bin")}:${process.env.PATH ?? ""}`,
    ...(o.extraEnv ?? {}),
  });
  return new Promise((res) => {
    const child = spawn(bins().claude, ["--model", model, ...flags], { cwd: o.cwd ?? projectsDir(), env, stdio: ["pipe", "pipe", "pipe"] });
    listenForStop(child, o.signal);
    let out = "";
    let err = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5000).unref();
    }, o.timeoutMs ?? 10 * 60_000);
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    child.on("error", (e) => {
      clearTimeout(timer);
      res({ ok: false, refused: false, code: null, result: "", error: e.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      let result = "";
      let isError = false;
      let sessionId: string | null = null;
      try {
        const j = JSON.parse(out) as { result?: string; is_error?: boolean; session_id?: string };
        result = typeof j.result === "string" ? j.result : "";
        isError = j.is_error === true;
        if (typeof j.session_id === "string" && j.session_id.trim()) sessionId = j.session_id.trim();
      } catch {
        result = out.trim();
      }
      const ok = code === 0 && !timedOut && !isError;
      res({ ok, refused: false, code, result, error: timedOut ? "timed out" : err.trim().slice(-2000), ...(sessionId ? { sessionId } : {}) });
    });
    child.stdin.end(o.prompt);
  });
}
