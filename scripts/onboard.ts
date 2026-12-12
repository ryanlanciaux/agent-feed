import { accessSync, constants, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { effectiveDispatcher, effectivePool, encodeAgentsConfig, type AgentsConfig } from "../src/shared/agents.ts";
import { loadAgentsConfig } from "../dispatcher/config.ts";
import { bins, FEED_BIN, guard, guardCli, projectsDir, REPO, resolveCliBin, run, scrubbedEnv } from "../dispatcher/herdr.ts";
import { hcBin } from "../dispatcher/hc.ts";
import { probeKind } from "../dispatcher/launch.ts";

const path = resolve(process.env.FEED_AGENTS_CONFIG || resolve(REPO, "agents.json"));
const existing = existsSync(path);
const doctor = process.argv.includes("--check");
const executable = (bin: string) => (bin.includes("/") ? [""] : (process.env.PATH ?? "").split(delimiter)).some(dir => {
  try {
    const file = resolve(dir, bin);
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch { return false; }
});

async function setup() {
  const hc = executable(hcBin());
  const provider = process.argv.find(arg => arg.startsWith("--provider="))?.split("=")[1];
  if (existing) {
    if (provider) throw new Error("Configuration already exists. Change the primary in Agents.");
    console.log("Keeping your existing agent settings.");
    return loadAgentsConfig(path);
  }
  if (doctor) throw new Error("Run pnpm onboard to choose a primary, or pnpm demo to try the feed.");
  const suggested = executable(resolveCliBin("FEED_CODEX_BIN", "codex")) ? "codex" : "claude";
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    if (!provider && !process.stdin.isTTY) throw new Error("Use --provider=codex or --provider=claude");
    const kind = provider ?? ((await prompt.question(`Primary CLI, codex or claude [${suggested}] `)).trim().toLowerCase() || suggested);
    if (kind !== "codex" && kind !== "claude") throw new Error("Choose codex or claude.");
    const base: AgentsConfig = { dispatcher: { kind, model: kind === "codex" ? "" : "opus" }, maxConcurrent: 3, agents: [] };
    const parallel = hc && !provider && /^y(es)?$/i.test((await prompt.question("Enable up to three hc workers? Each uses your provider account. [y/N] ")).trim());
    const config: AgentsConfig = parallel ? base : { ...base, pool: { ...effectivePool(base), mode: "solo" } };
    console.log(`Projects folder — ${projectsDir()}`);
    console.log("Live agents can edit files and run commands unattended. Only use trusted projects and keep access private.");
    if (!provider && !/^y(es)?$/i.test((await prompt.question("Save local settings and create the projects folder if missing? [y/N] ")).trim())) return;
    mkdirSync(projectsDir(), { recursive: true });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, encodeAgentsConfig(config), { flag: "wx", mode: 0o600 });
    console.log("Saved local settings. Change models and delegation in Agents.");
    return config;
  } finally { prompt.close(); }
}

async function check(config: AgentsConfig) {
  const primary = effectiveDispatcher(config);
  const pool = effectivePool(config, primary);
  let failed = false;
  const report = (ok: boolean, message: string) => {
    if (!ok) failed = true;
    console.log(ok ? "✓" : "✗", message);
  };
  console.log(`Primary — ${primary.kind} / ${primary.model || "CLI default"}`);
  report(Number(process.versions.node.split(".")[0]) >= 24, "Node 24 or newer");
  report(statSync(projectsDir(), { throwIfNoEntry: false })?.isDirectory() === true, `Projects folder — ${projectsDir()} (set FEED_PROJECTS_DIR in .env)`);
  report(executable(FEED_BIN), "Executable bin/feed");
  const bin = primary.kind === "claude" ? bins().claude : resolveCliBin(`FEED_${primary.kind.toUpperCase()}_BIN`, primary.kind);
  if (!executable(bin)) report(false, `Install the ${primary.kind} CLI or set FEED_${primary.kind.toUpperCase()}_BIN in .env`);
  else {
    if (primary.kind === "codex") report((await probeKind("codex")).ok, "Codex login · sign in with codex login");
    if (primary.kind === "claude") {
      const auth = await run(bin, ["auth", "status"], { env: scrubbedEnv(), timeoutMs: 8000 });
      report(auth.code === 0 && !/"loggedIn"\s*:\s*false/.test(auth.stdout), "Claude login · sign in with claude auth login");
    }
    const result = primary.kind === "claude" ? await guard(primary.model, ["-p"]) : await guardCli(primary.kind, primary.model, bin);
    report(result.code === 0, "Model guard · check the selected model and guard policy");
  }
  if (pool.mode !== "solo") {
    report(executable(hcBin()), "Parallel workers require hc · install herdr-core or choose Solo");
    report(executable("git"), "Git for isolated edits");
    report(pool.entries.some(e => e.enabled && (pool.allowMixed || (e.kind === primary.kind && e.model === primary.model))), "At least one eligible worker model");
  } else console.log("Solo mode · hc is optional");
  if (failed) process.exitCode = 1;
  console.log(failed ? "Fix the checks above and rerun pnpm run doctor. You can also try pnpm demo." :
    `Checks passed. Run pnpm dev and open http://localhost:${process.env.FEED_WEB_PORT ?? 5360}`);
}

try {
  const config = await setup();
  if (config) await check(config);
} catch (e) {
  console.error(e instanceof Error ? e.message : "Setup failed");
  process.exitCode = 1;
}
