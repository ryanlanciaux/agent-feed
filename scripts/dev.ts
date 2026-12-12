import { createServer } from "node:net";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { SCRUB_VARS } from "../dispatcher/herdr.ts";

const REPO = resolve(import.meta.dirname, "..");
const demo = process.argv.includes("--demo");
const noDispatch = !demo && (process.argv.includes("--no-dispatch") || process.env.FEED_NO_DISPATCH === "1");
if (demo) {
  const dir = resolve(REPO, "data/demo");
  const agents = resolve(dir, "agents.json");
  mkdirSync(resolve(dir, "projects"), { recursive: true });
  if (!existsSync(agents)) writeFileSync(agents, JSON.stringify({ agents: [], maxConcurrent: 1 }), { flag: "wx" });
  Object.assign(process.env, {
    FEED_API_HOST: "127.0.0.1", FEED_WEB_HOST: "127.0.0.1", FEED_ALLOWED_HOSTS: "", FEED_DEVTOOLS: "0",
    FEED_API_PORT: "5371", FEED_WEB_PORT: "5370", FEED_URL: "http://127.0.0.1:5371",
    FEED_STATE_DIR: dir, FEED_DB: resolve(dir, "feed.db"), FEED_AGENTS_CONFIG: agents,
    FEED_PROJECTS_DIR: resolve(dir, "projects"), FEED_INTELLIGENCE_CONFIG: resolve(dir, "intelligence.local.json"),
    FEED_SKIP_EMBED: "1", FEED_ASK_MODEL: "off", FEED_DISPATCH_DRY: "1", FEED_DEMO: "1",
    FEED_USER: "human", FEED_USER_NAME: "Human",
  });
  console.log("Demo · http://localhost:5370 · simulated replies, separate local data");
}
// Avoid attaching a new dispatcher to another feed when a port is occupied.
for (const [port, host] of [
  [Number(process.env.FEED_API_PORT ?? 5361), process.env.FEED_API_HOST ?? "127.0.0.1"],
  [Number(process.env.FEED_WEB_PORT ?? 5360), process.env.FEED_WEB_HOST ?? "127.0.0.1"],
] as const) {
  await new Promise<void>((accept, reject) => {
    const probe = createServer();
    probe.once("error", () => reject(new Error(`Cannot start agent-feed on ${host}:${port}. Check for a running instance or choose another port.`)));
    probe.listen(port, host, () => probe.close(() => accept()));
  });
}
const envArgs = demo ? [] : ["--env-file-if-exists=.env"];

interface ChildSpec {
  readonly name: string;
  readonly color: string;
  readonly cmd: string;
  readonly args: ReadonlyArray<string>;
  readonly env?: NodeJS.ProcessEnv;
}

const RESET = "\x1b[0m";
const scrubbed = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of SCRUB_VARS) delete env[k];
  return env;
};

const nodeBin = process.execPath;
const viteBin = resolve(REPO, "node_modules/.bin/vite");

const specs: ChildSpec[] = [
  {
    name: "api",
    color: "\x1b[34m",
    cmd: nodeBin,
    args: ["--disable-warning=ExperimentalWarning", ...envArgs, "--watch", "server/main.ts"],
  },
  {
    name: "web",
    color: "\x1b[32m",
    cmd: viteBin,
    args: [],
  },
  ...(!noDispatch
    ? [
        {
          name: "dispatcher",
          color: "\x1b[35m",
          cmd: nodeBin,
          args: ["--disable-warning=ExperimentalWarning", "dispatcher/main.ts"],
          env: scrubbed(),
        },
      ]
    : []),
];

const children: ChildProcess[] = [];
let shuttingDown = false;

function pipeLines(stream: NodeJS.ReadableStream | null, prefix: string, out: NodeJS.WriteStream): void {
  if (!stream) return;
  let buf = "";
  stream.on("data", (chunk: Buffer) => {
    buf += chunk.toString();
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      out.write(`${prefix} ${buf.slice(0, i)}\n`);
      buf = buf.slice(i + 1);
    }
  });
  stream.on("end", () => {
    if (buf) out.write(`${prefix} ${buf}\n`);
  });
}

function shutdown(code = 0): void {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  }
  setTimeout(() => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
    process.exit(code);
  }, 4000).unref();
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

for (const spec of specs) {
  const prefix = `${spec.color}[${spec.name}]${RESET}`;
  const child = spawn(spec.cmd, spec.args, {
    cwd: REPO,
    env: spec.env ?? process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  pipeLines(child.stdout, prefix, process.stdout);
  pipeLines(child.stderr, prefix, process.stderr);
  child.on("exit", (code) => {
    if (!shuttingDown) {
      console.error(`${prefix} exited with code ${code ?? 0}`);
      shutdown(code ?? 1);
    }
  });
}
