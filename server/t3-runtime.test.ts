import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeAgentsConfig, parseAgentsConfig, runtimeFor, type AgentsConfig, type ConfiguredAgent } from "../src/shared/agents.ts";
import { FeedDb } from "./db.ts";
import { buildRoster, patchAgent } from "./agents-http.ts";

const agent = (over: Partial<ConfiguredAgent> = {}): ConfiguredAgent => ({
  handle: "architect",
  name: "Architect",
  avatar: "A",
  color: "#7856ff",
  kind: "claude",
  model: "opus",
  role: "Design.",
  cwd: "~/projects",
  enabled: true,
  routable: true,
  ...over,
});

test("repo agents.example.json parses, defaults to hc, and round-trips", () => {
  const raw = readFileSync(new URL("../agents.example.json", import.meta.url), "utf8");
  const config = parseAgentsConfig(raw);
  assert.equal(config.runtime, "hc");
  assert.equal(runtimeFor(config.agents[0]!, config), "hc");
  const again = parseAgentsConfig(encodeAgentsConfig(config));
  assert.deepEqual(again, config);
});

test("top-level and per-agent runtime parse; invalid value rejected", () => {
  const config = parseAgentsConfig({ maxConcurrent: 2, runtime: "hc", agents: [agent(), agent({ handle: "b", runtime: "t3" })] });
  assert.equal(config.runtime, "hc");
  assert.equal(runtimeFor(config.agents[0]!, config), "hc");
  assert.equal(runtimeFor(config.agents[1]!, config), "t3");
  assert.throws(() => parseAgentsConfig({ maxConcurrent: 2, agents: [agent({ runtime: "docker" as never })] }));
  assert.throws(() => parseAgentsConfig({ maxConcurrent: 2, runtime: "x", agents: [] }));
});

test("runtimeFor precedence: default hc, override, config default, agy forced hc", () => {
  assert.equal(runtimeFor(agent()), "hc");
  assert.equal(runtimeFor(agent(), { runtime: "t3" }), "t3");
  assert.equal(runtimeFor(agent({ runtime: "t3" }), { runtime: "hc" }), "t3");
  assert.equal(runtimeFor(agent({ runtime: "hc" }), { runtime: "t3" }), "hc");
  assert.equal(runtimeFor(agent({ kind: "agy", model: "", runtime: "t3" }), { runtime: "t3" }), "hc");
});

test("db t3Url: set, clear, reject non-http, migration idempotent", () => {
  const dir = mkdtempSync(join(tmpdir(), "feed-t3db-"));
  try {
    const path = join(dir, "t.db");
    const db = new FeedDb(path);
    assert.equal(db.patchAuthor("zed", { t3Url: "https://t3.example/thread/1" }).author.t3Url, "https://t3.example/thread/1");
    assert.equal(db.patchAuthor("zed", { t3Url: null }).author.t3Url, null);
    assert.throws(() => db.patchAuthor("zed", { t3Url: "javascript:alert(1)" }), { status: 400 });
    assert.throws(() => db.patchAuthor("zed", { t3Url: "http://x/" + "a".repeat(512) }), { status: 400 });
    db.close();
    const again = new FeedDb(path);
    assert.equal(again.authorByHandle("zed")!.t3Url, null);
    again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("db migration adds t3_url to a pre-existing authors table", () => {
  const dir = mkdtempSync(join(tmpdir(), "feed-t3mig-"));
  try {
    const path = join(dir, "t.db");
    new FeedDb(path).close();
    const { DatabaseSync } = require_sqlite();
    const raw = new DatabaseSync(path);
    raw.exec("ALTER TABLE authors DROP COLUMN t3_url");
    raw.close();
    const db = new FeedDb(path);
    assert.equal(db.patchAuthor("zed", { t3Url: "http://a/b" }).author.t3Url, "http://a/b");
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function require_sqlite() {
  return process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
}

test("patchAgent sets and clears runtime", () => {
  const base: AgentsConfig = { maxConcurrent: 2, agents: [agent()] };
  const set = patchAgent(base, "architect", { runtime: "hc" });
  assert.equal(set.agents[0]!.runtime, "hc");
  const cleared = patchAgent(set, "architect", { runtime: "" });
  assert.ok(!("runtime" in cleared.agents[0]!));
  assert.ok(!("runtime" in patchAgent(set, "architect", { runtime: null }).agents[0]!));
  assert.ok(!encodeAgentsConfig(cleared).includes('"runtime"'));
  assert.throws(() => patchAgent(base, "architect", { runtime: "bogus" }), { status: 400 });
  assert.equal(patchAgent(set, "architect", { name: "X" }).agents[0]!.runtime, "hc");
});

test("buildRoster takes t3 agents' status from the owned registry", async () => {
  const dir = mkdtempSync(join(tmpdir(), "feed-t3roster-"));
  const saved = { s: process.env.FEED_STATE_DIR, p: process.env.FEED_SKIP_KIND_PROBE, h: process.env.FEED_HC_BIN };
  try {
    const rec = (name: string, extra: object) => ({ name, herdrName: name, paneId: "", tabId: "", workspaceId: "", parentId: "", model: "sonnet", cwd: "/", createdAt: "", lastActive: "", ...extra });
    writeFileSync(
      join(dir, "owned-agents.json"),
      JSON.stringify({
        agents: {
          busy: rec("busy", { runtime: "t3", t3RunId: "run1", t3Url: "https://t3.example/t/busy" }),
          calm: rec("calm", { runtime: "t3", t3RunId: null }),
        },
      }),
    );
    process.env.FEED_STATE_DIR = dir;
    process.env.FEED_SKIP_KIND_PROBE = "1";
    process.env.FEED_HC_BIN = join(dir, "nonexistent-hc");
    const config: AgentsConfig = {
      maxConcurrent: 2,
      agents: [agent({ handle: "busy", runtime: "t3" }), agent({ handle: "calm", runtime: "t3" }), agent({ handle: "gone", runtime: "t3" }), agent({ handle: "old", runtime: "hc" })],
    };
    const { agents } = await buildRoster(config);
    const by = Object.fromEntries(agents.map((a) => [a.handle, a]));
    assert.deepEqual([by.busy!.live, by.busy!.status, by.busy!.hcAddress, by.busy!.t3Url], [true, "working", null, "https://t3.example/t/busy"]);
    assert.deepEqual([by.calm!.live, by.calm!.status], [true, "idle"]);
    assert.deepEqual([by.gone!.live, by.gone!.status], [false, "offline"]);
    assert.equal(by.old!.effectiveRuntime, "hc");
    assert.equal(by.old!.live, false);
  } finally {
    for (const [k, v] of [["FEED_STATE_DIR", saved.s], ["FEED_SKIP_KIND_PROBE", saved.p], ["FEED_HC_BIN", saved.h]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("patchAgent clears cwd to inherit FEED_PROJECTS_DIR", () => {
  const base: AgentsConfig = { maxConcurrent: 2, agents: [agent()] };
  assert.equal(base.agents[0]!.cwd, "~/projects");
  const cleared = patchAgent(base, "architect", { cwd: "" });
  assert.equal(cleared.agents[0]!.cwd, undefined);
  const set = patchAgent(cleared, "architect", { cwd: "~/code" });
  assert.equal(set.agents[0]!.cwd, "~/code");
});
