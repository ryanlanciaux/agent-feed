import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentsConfig, ConfiguredAgent } from "../src/shared/agents.ts";
import { parseAgentsConfig } from "../src/shared/agents.ts";
import type { FeedClient } from "./client.ts";
import { FEED_BIN, loadOwned, saveOwned, type OwnedAgent } from "./herdr.ts";
import { launchAgent, liveStepCount, selectRuntime, t3Prompt, T3Runtime, type AgentRuntime, type StartRequest } from "./runtime.ts";
import {
  decodeT3,
  finalAssistantText,
  loadT3Projects,
  localThreadUrl,
  phaseOf,
  T3Cli,
  t3ErrorText,
  t3ModelSelection,
  T3SendResult,
  T3ShowResult,
  T3StartResult,
} from "./t3.ts";
import { FakeT3 } from "./t3fake.ts";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");

const dir = mkdtempSync(join(tmpdir(), "feed-runtime-test-"));
mkdirSync(join(dir, "projects/repo"), { recursive: true });
process.env.FEED_STATE_DIR = join(dir, "state");
process.env.FEED_PROJECTS_DIR = join(dir, "projects");
process.env.FEED_T3_WEB_URL = "http://t3.local:3773";

beforeEach(() => rmSync(join(dir, "state"), { recursive: true, force: true }));

const agent = (over: Partial<ConfiguredAgent> = {}): ConfiguredAgent => ({
  handle: "coder",
  name: "Coder",
  avatar: "💻",
  color: "#1d9bf0",
  kind: "claude",
  model: "sonnet",
  role: "You are @coder.",
  cwd: join(dir, "projects/repo"),
  enabled: true,
  routable: true,
  ...over,
});

const config = (over: Partial<AgentsConfig> = {}, agents: ConfiguredAgent[] = [agent()]): AgentsConfig => ({ maxConcurrent: 3, agents, ...over });

class FakeClient {
  readonly base = "http://127.0.0.1:9";
  readonly posts: Array<{ body: string; as?: string; parentId?: string | null }> = [];
  readonly patches: Array<{ handle: string; patch: Record<string, unknown> }> = [];
  async createPost(body: string, o: { as?: string; parentId?: string | null } = {}) {
    this.posts.push({ body, ...o });
    return { id: `p${this.posts.length}` };
  }
  async patchAuthor(handle: string, patch: Record<string, unknown>) {
    this.patches.push({ handle, patch });
    return {};
  }
}

const fakeHc = (calls: StartRequest[]): AgentRuntime => ({
  name: "hc",
  async start(req) {
    calls.push(req);
    const now = new Date().toISOString();
    const rec: OwnedAgent = { name: req.agent.handle, herdrName: req.agent.handle, paneId: "hc:1", tabId: req.agent.handle, workspaceId: "hc", parentId: req.parentId, model: "sonnet", cwd: req.agent.cwd ?? "", createdAt: now, lastActive: now, runtime: "hc" };
    const all = loadOwned();
    all[rec.name] = rec;
    saveOwned(all);
    return { ok: true, rec, reused: false, hcAddress: "hc:1", hcStatus: "working" };
  },
  async send(rec) {
    return rec;
  },
  async close() {},
});

test("T3 JSON fixtures from the real 0.1.7 CLI parse at the boundary", () => {
  const done = decodeT3(T3ShowResult, fixture("t3-show-completed.json"), "show");
  assert.equal(phaseOf(done.thread), "done");
  assert.equal(finalAssistantText(done), "ok");
  const failed = decodeT3(T3ShowResult, fixture("t3-show-failed.json"), "show");
  assert.equal(phaseOf(failed.thread), "failed");
  assert.match(finalAssistantText(failed), /issue with the selected model/);
  const running = decodeT3(T3ShowResult, fixture("t3-show-running.json"), "show");
  assert.equal(phaseOf(running.thread), "active");
  const start = decodeT3(T3StartResult, fixture("t3-start.json"), "start");
  assert.match(start.threadId, /^mcp:/);
  assert.match(start.runId ?? "", /ordinal:1$/);
  const send = decodeT3(T3SendResult, fixture("t3-send.json"), "send");
  assert.equal(send.delivery, "started");
  assert.throws(() => decodeT3(T3ShowResult, '{"thread":{}}', "show"), /unexpected JSON shape/);
  assert.throws(() => decodeT3(T3ShowResult, "oops", "show"), /expected JSON/);
});

test("phaseOf: waiting and pending requests need a human; idle is not a failure", () => {
  const base = decodeT3(T3ShowResult, fixture("t3-show-completed.json"), "show").thread;
  assert.equal(phaseOf({ ...base, status: "waiting" }), "waiting");
  assert.equal(phaseOf({ ...base, status: "running", pendingRequestCount: 1 }), "waiting");
  assert.equal(phaseOf({ ...base, status: "interrupted" }), "failed");
  assert.equal(phaseOf({ ...base, status: "idle" }), "idle");
  assert.equal(phaseOf({ ...base, status: "queued" }), "active");
});

test("thread links point at the local T3 server; CLI stack traces shrink to one line", () => {
  assert.equal(localThreadUrl("https://app.t3.codes/threads/env/mcp%3Aabc", "http://192.0.2.10:3773"), "http://192.0.2.10:3773/threads/env/mcp%3Aabc");
  assert.equal(localThreadUrl("https://app.t3.codes/threads/env/x", null), "https://app.t3.codes/threads/env/x");
  assert.equal(
    t3ErrorText("[19:36:54.512] ERROR (#2): ProjectAlreadyExistsError: An active project already exists for '/x'.\n    at file:///t3:1:1"),
    "ProjectAlreadyExistsError: An active project already exists for '/x'.",
  );
});

test("model mapping per kind; agy has no T3 provider", () => {
  assert.deepEqual(t3ModelSelection(agent({ model: "opus" })), { provider: "claudeAgent", model: "claude-opus-5-5" });
  assert.deepEqual(t3ModelSelection(agent({ model: "sonnet" })), { provider: "claudeAgent", model: "claude-sonnet-5-5" });
  assert.deepEqual(t3ModelSelection(agent({ model: "claude-opus-5-5" })), { provider: "claudeAgent", model: "claude-opus-5-5" });
  assert.deepEqual(t3ModelSelection(agent({ kind: "grok", model: "grok-4.6" })), { provider: "grok", model: "grok-4.6" });
  assert.deepEqual(t3ModelSelection(agent({ kind: "codex", model: "" }), () => "gpt-x"), { provider: "codex", model: "gpt-x" });
  assert.equal(t3ModelSelection(agent({ kind: "agy", model: "" })), null);
});

test("runtime selection: hc by default, config default, per-agent override, agy always hc, FEED_RUNTIME opt-in and override", () => {
  assert.equal(selectRuntime(agent(), config(), {}), "hc");
  assert.equal(selectRuntime(agent(), undefined, {}), "hc");
  assert.equal(selectRuntime(agent(), config({ runtime: "t3" }), {}), "t3");
  assert.equal(selectRuntime(agent({ runtime: "t3" }), config({ runtime: "hc" }), {}), "t3");
  assert.equal(selectRuntime(agent({ runtime: "hc" }), config({ runtime: "t3" }), {}), "hc");
  assert.equal(selectRuntime(agent({ kind: "agy", model: "", runtime: "t3" }), config({ runtime: "t3" }), {}), "hc");
  assert.equal(selectRuntime(agent(), config(), { FEED_RUNTIME: "t3" }), "t3");
  assert.equal(selectRuntime(agent(), config({ runtime: "t3" }), { FEED_RUNTIME: "hc" }), "hc");
  assert.equal(selectRuntime(agent({ kind: "agy", model: "" }), config(), { FEED_RUNTIME: "t3" }), "hc");
  const shipped = parseAgentsConfig(readFileSync(join(import.meta.dirname, "..", "agents.example.json"), "utf8"));
  assert.equal(shipped.runtime, "hc");
  for (const a of shipped.agents) assert.equal(selectRuntime(a, shipped, {}), "hc");
});

test("t3Prompt: every feed command carries FEED_URL and --as, identity is not claimed as preset", () => {
  const p = t3Prompt(`Reply with: ${FEED_BIN} reply p1 "x"  (your identity is preset as @coder; ...)\nLook up: ${FEED_BIN} recall "q"`, "coder", "http://127.0.0.1:5999");
  assert.ok(p.includes(`FEED_URL=http://127.0.0.1:5999 ${FEED_BIN} --as coder reply p1`));
  assert.ok(p.includes(`FEED_URL=http://127.0.0.1:5999 ${FEED_BIN} --as coder recall`));
  assert.ok(!p.includes("identity is preset"));
  assert.match(p, /running as a T3 Code thread/);
});

test("T3Runtime.start: registers the project once, starts with mapped model, records thread and local link", async () => {
  const fake = new FakeT3();
  const rt = new T3Runtime(new T3Cli(fake.exec), { startProbeMs: 5, pollMs: 1 });
  const req: StartRequest = { agent: agent({ model: "opus" }), prompt: `do it with ${FEED_BIN} reply p1 "x"`, parentId: "p1", feedUrl: "http://127.0.0.1:5999", title: "@coder: do it" };
  const r = await rt.start(req);
  assert.ok(r.ok);
  assert.equal(r.rec.runtime, "t3");
  assert.equal(r.rec.t3ThreadId, "mcp:t1");
  assert.equal(r.rec.t3Url, "http://t3.local:3773/threads/env-1/mcp%3At1");
  assert.ok(r.rec.t3RunId);
  assert.equal(loadOwned().coder?.t3ThreadId, "mcp:t1");
  const start = fake.calls.find((c) => c[1] === "start")!;
  assert.deepEqual(start.slice(start.indexOf("--provider"), start.indexOf("--provider") + 4), ["--provider", "claudeAgent", "--model", "claude-opus-5-5"]);
  assert.ok(fake.threads.get("mcp:t1")!.messages[0]!.text.includes("--as coder"));
  assert.deepEqual(loadT3Projects().projects[join(dir, "projects/repo")]?.added, true);
  // A second start in the same cwd does not add the project again.
  await rt.start(req);
  assert.equal(fake.calls.filter((c) => c[0] === "project").length, 1);
});

test("a T3 run that fails right away falls back to hc after the jump-in line, and says so", async () => {
  const fake = new FakeT3();
  fake.startStatus = "failed";
  fake.startReply = "There's an issue with the selected model (bogus).";
  const hcCalls: StartRequest[] = [];
  const client = new FakeClient();
  const r = await launchAgent({
    agent: agent(),
    config: config({ runtime: "t3" }),
    prompt: "task",
    parentId: "p1",
    client: client as unknown as FeedClient,
    runtimes: { t3: new T3Runtime(new T3Cli(fake.exec), { startProbeMs: 50, pollMs: 1 }), hc: fakeHc(hcCalls) },
    env: {},
  });
  assert.ok(r.ok && r.runtime === "hc" && /issue with the selected model/.test(r.fallbackReason ?? ""));
  assert.equal(hcCalls.length, 1);
  assert.match(client.posts[0]!.body, /on it in T3/);
  assert.match(client.posts[1]!.body, /T3 run failed right away .*issue with the selected model.* @coder runs on hc instead/);
  assert.equal(loadOwned().coder?.runtime, "hc");
});

test("launchAgent: T3 start posts the jump-in link as @dispatcher and puts t3Url on the author", async () => {
  const fake = new FakeT3();
  const hcCalls: StartRequest[] = [];
  const client = new FakeClient();
  const r = await launchAgent({
    agent: agent(),
    config: config({ runtime: "t3" }),
    prompt: "task",
    parentId: "p1",
    client: client as unknown as FeedClient,
    runtimes: { t3: new T3Runtime(new T3Cli(fake.exec), { startProbeMs: 5, pollMs: 1 }), hc: fakeHc(hcCalls) },
    env: {},
  });
  assert.ok(r.ok && r.runtime === "t3");
  assert.equal(hcCalls.length, 0);
  assert.equal(client.posts.length, 1);
  assert.equal(client.posts[0]!.as, "dispatcher");
  assert.equal(client.posts[0]!.parentId, "p1");
  assert.match(client.posts[0]!.body, /@coder is on it in T3: http:\/\/t3\.local:3773\/threads\/env-1\/mcp%3At1$/);
  assert.equal(client.patches[0]!.patch.t3Url, "http://t3.local:3773/threads/env-1/mcp%3At1");
  assert.equal(client.patches[0]!.patch.status, "working");
});

test("launchAgent: unreachable T3 falls back to hc and says so in the thread", async () => {
  const fake = new FakeT3();
  fake.unreachable = true;
  const hcCalls: StartRequest[] = [];
  const client = new FakeClient();
  const r = await launchAgent({
    agent: agent(),
    config: config({ runtime: "t3" }),
    prompt: "task",
    parentId: "p1",
    client: client as unknown as FeedClient,
    runtimes: { t3: new T3Runtime(new T3Cli(fake.exec), { startProbeMs: 5, pollMs: 1 }), hc: fakeHc(hcCalls) },
    env: {},
  });
  assert.ok(r.ok && r.runtime === "hc" && /No running T3 Code server/.test(r.fallbackReason ?? ""));
  assert.equal(hcCalls.length, 1);
  assert.match(client.posts[0]!.body, /T3 was unavailable .* @coder runs on hc instead\. Attach with `hc attach coder`/);
  assert.equal(client.patches[0]!.patch.paneId, "hc:1");
});

test("launchAgent: hc agents (and agy) never touch T3", async () => {
  const fake = new FakeT3();
  const hcCalls: StartRequest[] = [];
  const client = new FakeClient();
  const rts = { t3: new T3Runtime(new T3Cli(fake.exec), { startProbeMs: 5, pollMs: 1 }), hc: fakeHc(hcCalls) };
  const neon = agent({ handle: "neon", kind: "agy", model: "" });
  const r = await launchAgent({ agent: neon, config: config({}, [neon]), prompt: "task", parentId: "p1", client: client as unknown as FeedClient, runtimes: rts, env: {} });
  assert.ok(r.ok && r.runtime === "hc");
  assert.equal(fake.calls.length, 0);
  // Single-agent hc routing stays quiet, as before.
  assert.equal(client.posts.length, 0);
});

test("launchAgent: default runtime is hc and never touches T3", async () => {
  const fake = new FakeT3();
  const hcCalls: StartRequest[] = [];
  const client = new FakeClient();
  const r = await launchAgent({
    agent: agent(),
    config: config(),
    prompt: "task",
    parentId: "p1",
    client: client as unknown as FeedClient,
    runtimes: { t3: new T3Runtime(new T3Cli(fake.exec), { startProbeMs: 5, pollMs: 1 }), hc: fakeHc(hcCalls) },
    env: {},
  });
  assert.ok(r.ok && r.runtime === "hc");
  assert.equal(fake.calls.length, 0);
  assert.equal(hcCalls.length, 1);
  assert.equal(client.posts.length, 0);
});

test("liveStepCount counts active T3 runs and hc terminals, not idle T3 threads", () => {
  const now = new Date().toISOString();
  const base = { herdrName: "x", paneId: "", tabId: "x", parentId: "p", model: "sonnet" as const, cwd: "/", createdAt: now, lastActive: now };
  assert.equal(
    liveStepCount({
      a: { ...base, name: "a", workspaceId: "t3", runtime: "t3", t3ThreadId: "t1", t3RunId: "r1" },
      b: { ...base, name: "b", workspaceId: "t3", runtime: "t3", t3ThreadId: "t2", t3RunId: null },
      c: { ...base, name: "c", workspaceId: "hc", runtime: "hc" },
      d: { ...base, name: "d", workspaceId: "hc" },
    }),
    3,
  );
});

test("signalledFailure: a newest --failed or --ask post means the step did not finish; --final or no signal does not", async () => {
  const { signalledFailure } = await import("./runtime.ts");
  assert.equal(signalledFailure([]), null);
  assert.equal(signalledFailure([{ final: false, attention: null }]), null);
  assert.equal(signalledFailure([{ final: true }, { attention: "failed" }]), null, "a later --final wins");
  assert.equal(signalledFailure([{ attention: "failed" }, { final: true }]), "agent reported failure");
  assert.equal(signalledFailure([{ attention: "ask" }]), "agent needs a decision");
});
