import { claimDispatcher } from "./health.ts";
import { FeedClient } from "./client.ts";
import { watchAgentsConfig } from "./config.ts";
import { Dispatcher } from "./core.ts";
import { runScout } from "./scout.ts";
import { selectRuntime } from "./runtime.ts";
import type { AgentsConfig } from "../src/shared/agents.ts";

const runtimeSummary = (cfg: AgentsConfig) =>
  cfg.agents
    .filter((a) => a.enabled)
    .map((a) => `@${a.handle}=${selectRuntime(a, cfg)}`)
    .join(" ");

const lease = claimDispatcher();
let connected = false;
const beat = () => lease.beat(connected ? dry ? "dry" : "online" : "connecting");
process.once("exit", () => lease.close());
const client = new FeedClient();
const dry = process.env.FEED_DISPATCH_DRY === "1";
const log = (...a: unknown[]) => console.log(new Date().toISOString(), "[dispatcher]", ...a);
const agentsWatch = watchAgentsConfig(
  (cfg, source) =>
    log(`agents config ${source}: ${cfg.agents.filter((a) => a.enabled).length} enabled / ${cfg.agents.length}, maxConcurrent=${cfg.maxConcurrent}; runtimes: ${runtimeSummary(cfg)}`),
  { onError: (e) => log("agents config error (keeping last good):", e.message) },
);
if (!process.env.FEED_MAX_AGENTS) process.env.FEED_MAX_AGENTS = String(agentsWatch.current().maxConcurrent);
const minutes = Number(process.env.FEED_TURN_TIMEOUT_MIN ?? 45);
if (!Number.isInteger(minutes) || minutes < 1 || minutes > 240) throw new Error("FEED_TURN_TIMEOUT_MIN must be an integer from 1 to 240");
const d = new Dispatcher({
  runTimeoutMs: minutes * 60_000,
  client,
  dry,
  concurrency: Number(process.env.FEED_DISPATCH_CONCURRENCY ?? 1),
  idleTtlMs: Number(process.env.FEED_IDLE_TTL_MIN ?? 30) * 60_000,
  getConfig: () => agentsWatch.current(),
});
log(`starting${dry ? " (DRY: no claude, no herdr)" : ""}, feed ${client.base}`);

const ac = new AbortController();
let stopping = false;
const stop = () => {
  if (stopping) process.exit(1);
  stopping = true;
  log("stopping");
  ac.abort();
  agentsWatch.close();
  void d.shutdown().then(() => process.exit(0));
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

if (!dry) {
  const sweep = setInterval(() => void d.serial(() => d.sweep()).catch((e: Error) => log("sweep error:", e.message)), 5 * 60_000);
  sweep.unref();
  // T3 runs and multi-agent plans advance on this pulse; plan state lives on disk, so a restart picks up where it left off.
  const pulseMs = Number(process.env.FEED_PULSE_MS ?? 4000);
  const pulse = setInterval(() => void d.pulse(), pulseMs);
  pulse.unref();
  const scoutMin = Number(process.env.FEED_SCOUT_INTERVAL_MIN ?? 0);
  if (scoutMin > 0) {
    log(`scout every ${scoutMin} min`);
    setInterval(() => void runScout(client).catch((e: Error) => log("scout error:", e.message)), scoutMin * 60_000).unref();
  }
}

let syncing = false;
async function sync() {
  if (!connected || syncing || stopping) return;
  syncing = true;
  try { await d.catchUp(); }
  catch (e) { log("Recovery failed, will retry", e instanceof Error ? e.message : String(e)); }
  finally { syncing = false; }
}
beat();
setInterval(beat, 10_000).unref();
setInterval(() => void sync(), 30_000).unref();
let backoff = 1000;
while (!stopping) {
  try {
    await client.subscribe(
      (e) => {
        if (e.type === "agents.updated") agentsWatch.reload();
        d.onEvent(e);
      },
      ac.signal,
      () => {
        log("connected to /api/events");
        backoff = 1000;
        connected = true;
        beat();
        void sync();
      },
    );
    if (!stopping) log("event stream closed");
  } catch (e) {
    if (stopping) break;
    log(`event stream error: ${e instanceof Error ? e.message : e}`);
  }
  connected = false;
  beat();
  if (stopping) break;
  log(`reconnecting in ${backoff} ms`);
  await new Promise((r) => setTimeout(r, backoff));
  backoff = Math.min(backoff * 2, 30_000);
}
