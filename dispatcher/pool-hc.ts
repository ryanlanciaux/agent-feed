import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { hcBin } from "./hc.ts";
import { projectsDir, REPO, scrubbedEnv, stateDir } from "./herdr.ts";

const forwarded = [
  "HOME", "PATH", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "LC_ALL",
  "FEED_EXTRA_MODELS", "CODEX_HOME", "GROK_HOME", "CLAUDE_CONFIG_DIR", "FEED_USER", "FEED_USER_NAME", "FEED_UNATTENDED", "FEED_GUARD_BIN",
  "FEED_CLAUDE_BIN", "FEED_CODEX_BIN", "FEED_GROK_BIN", "FEED_AGY_BIN",
];

/** hc runs the program from its own core environment. Start clean at both boundaries. */
export function launchPoolRunner(id: string): number {
  if (!/^[0-9a-f]{6}$/.test(id)) throw new Error("invalid worker id");
  const state = resolve(stateDir());
  const dir = resolve(state, "workers", id);
  mkdirSync(dir, { recursive: true });
  const env = scrubbedEnv();
  for (const key of ["FEED_AS", "FEED_WORKER", "FEED_WORKER_ID", "FEED_WORKER_OWNER"]) delete env[key];
  const assignments = forwarded.flatMap((key) => env[key] === undefined ? [] : [`${key}=${env[key]}`]);

  // The hc client exits immediately. Have the actual Node process report its PID
  // before loading worker-run, even if the job finishes before hc returns.
  const startup = mkdtempSync(resolve(dir, ".launch-"));
  try {
    const preload = resolve(startup, "pid.mjs");
    const pidFile = resolve(startup, "pid");
    writeFileSync(preload, `import { writeFileSync, renameSync } from "node:fs";
const tmp = new URL("./tmp", import.meta.url);
writeFileSync(tmp, String(process.pid));
renameSync(tmp, new URL("./pid", import.meta.url));
`);
    execFileSync(hcBin(), [
      "run", "--bg", "--rm", "--no-parent", "--no-notify", "--name", `feed-job-${id}`, "--cwd", REPO,
      "--", "/usr/bin/env", "-i", ...assignments, `FEED_STATE_DIR=${state}`, `FEED_PROJECTS_DIR=${projectsDir()}`,
      process.execPath, "--disable-warning=ExperimentalWarning", "--import", pathToFileURL(preload).href,
      resolve(REPO, "dispatcher/worker-run.ts"), id,
    ], { env, timeout: 10_000, stdio: ["ignore", "pipe", "pipe"] });

    const deadline = Date.now() + 3000;
    const wait = new Int32Array(new SharedArrayBuffer(4));
    while (!existsSync(pidFile)) {
      if (Date.now() >= deadline) throw new Error(`hc runner for ${id} did not report its pid`);
      Atomics.wait(wait, 0, 0, 10);
    }
    const pid = Number(readFileSync(pidFile, "utf8"));
    if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error("invalid hc runner pid");
    return pid;
  } finally {
    rmSync(startup, { recursive: true, force: true });
  }
}
