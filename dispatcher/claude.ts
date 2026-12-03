import { USER_HANDLE } from "../src/shared/api.ts";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { bins, guard, projectsDir, REPO, scrubbedEnv } from "./herdr.ts";

export interface ClaudeRun {
  ok: boolean;
  refused: boolean;
  code: number | null;
  result: string;
  error: string;
}

export interface ClaudeOpts {
  model: "opus" | "sonnet";
  prompt: string;
  allowedTools: ReadonlyArray<string>;
  feedAs: string;
  feedUrl: string;
  timeoutMs?: number;
  cwd?: string;
}

/** Guard, then `claude -p` with keys scrubbed. A guard refusal returns refused=true without launching. */
export async function runClaude(o: ClaudeOpts): Promise<ClaudeRun> {
  const flags = ["-p", "--effort", "medium", "--output-format", "json", "--allowedTools", ...o.allowedTools];
  const g = await guard(o.model, flags);
  if (g.code !== 0) return { ok: false, refused: true, code: g.code, result: "", error: (g.stderr || g.stdout).trim() };

  const env = scrubbedEnv({
    FEED_AS: o.feedAs,
    FEED_USER: USER_HANDLE,
    FEED_URL: o.feedUrl,
    PATH: `${resolve(REPO, "bin")}:${process.env.PATH ?? ""}`,
  });
  return new Promise((res) => {
    const child = spawn(bins().claude, ["--model", o.model, ...flags], { cwd: o.cwd ?? projectsDir(), env, stdio: ["pipe", "pipe", "pipe"] });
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
      try {
        const j = JSON.parse(out) as { result?: string; is_error?: boolean };
        result = typeof j.result === "string" ? j.result : "";
        isError = j.is_error === true;
      } catch {
        result = out.trim();
      }
      const ok = code === 0 && !timedOut && !isError;
      res({ ok, refused: false, code, result, error: timedOut ? "timed out" : err.trim().slice(-2000) });
    });
    child.stdin.end(o.prompt);
  });
}
