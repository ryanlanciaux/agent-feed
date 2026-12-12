import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createFeedApp, type FeedApp } from "./app.ts";
import { FeedClient } from "../dispatcher/client.ts";
import { computeNextRunAt, nextCronAfter, parseCron, parseIntervalMs, validateSchedule } from "../src/shared/schedule.ts";
import { effectiveDispatcher, parseAgentsConfig, runtimeFor } from "../src/shared/agents.ts";
import { normalizeAgyModel, parseAgyModelsOutput } from "./models.ts";
import { watchAgentsConfig, writeAgentsConfig } from "../dispatcher/config.ts";

let app: FeedApp;
let client: FeedClient;
let dir: string;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "feed-persist-srv-"));
  app = createFeedApp({ dbPath: join(dir, "feed.db"), memoryJobs: false });
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
  client = new FeedClient(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}`);
});

after(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

test("schedule parser: intervals, 5-field cron, and validation", () => {
  assert.equal(parseIntervalMs("15m"), 15 * 60_000);
  assert.equal(parseIntervalMs("2h"), 2 * 3_600_000);
  assert.equal(parseIntervalMs("1d"), 86_400_000);
  assert.equal(parseIntervalMs("bad"), null);

  const cron = parseCron("30 9 * * 1-5");
  assert.ok(cron);
  assert.ok(cron.minute.values.has(30));
  assert.ok(cron.hour.values.has(9));
  assert.ok(cron.dow.values.has(1) && !cron.dow.values.has(0));

  const next = nextCronAfter("0 9 * * *", new Date("2026-06-01T08:15:00.000Z"));
  assert.ok(next);
  assert.equal(next.getMinutes(), 0);
  assert.equal(next.getHours(), 9);

  assert.equal(validateSchedule("interval", "30m"), null);
  assert.equal(validateSchedule("cron", "*/15 * * * *"), null);
  assert.equal(validateSchedule("git_push", "agent-feed"), null);
  assert.equal(validateSchedule("manual", ""), null);
  assert.ok(validateSchedule("cron", "not a cron"));
  assert.ok(validateSchedule("interval", "forever"));
  assert.ok(computeNextRunAt("interval", "10m", new Date("2026-06-01T00:00:00.000Z"))?.startsWith("2026-06-01T00:10:00"));
});

test("agents config supports session runtime, sessionScope, and configurable dispatcher", () => {
  const cfg = parseAgentsConfig({
    maxConcurrent: 3,
    runtime: "session",
    dispatcher: { kind: "codex", model: "gpt-5.3-codex", sessionScope: "agent" },
    agents: [
      {
        handle: "neon",
        name: "Neon",
        avatar: "⚡",
        color: "#7c3aed",
        kind: "agy",
        model: "",
        role: "Persistent agy assistant.",
        enabled: true,
        routable: true,
        runtime: "session",
        sessionScope: "thread",
      },
    ],
  });
  assert.equal(runtimeFor(cfg.agents[0]!, cfg), "session");
  const disp = effectiveDispatcher(cfg, {});
  assert.deepEqual({ kind: disp.kind, model: disp.model, sessionScope: disp.sessionScope }, { kind: "codex", model: "gpt-5.3-codex", sessionScope: "agent" });
  const envDisp = effectiveDispatcher(cfg, { FEED_DISPATCHER_KIND: "grok", FEED_DISPATCHER_MODEL: "grok-4.7", FEED_DISPATCHER_SCOPE: "thread" });
  assert.deepEqual({ kind: envDisp.kind, model: envDisp.model, sessionScope: envDisp.sessionScope }, { kind: "grok", model: "grok-4.7", sessionScope: "thread" });
});

test("sessions API: resolve, append turns, switch provider clears externalSessionId, reset clears history", async () => {
  const d1 = await client.resolveSession({
    handle: "dispatcher",
    scope: "agent",
    scopeKey: "main",
    provider: "claude",
    model: "opus",
  });
  assert.equal(d1.session.turns, 0);
  assert.equal(d1.session.externalSessionId, null);

  const d2 = await client.updateSession(d1.session.id, {
    externalSessionId: "cli-sess-123",
    summary: "- Discussed feed architecture",
    turns: [
      { role: "user", content: "Let's plan persistent memory" },
      { role: "assistant", content: "Using SQLite sessions + working notes" },
    ],
  });
  assert.equal(d2.session.turns, 2);
  assert.equal(d2.session.externalSessionId, "cli-sess-123");
  assert.equal(d2.turns.length, 2);

  // Switching provider clears externalSessionId while keeping summary & turns for continuity!
  const switched = await client.resolveSession({
    handle: "dispatcher",
    scope: "agent",
    scopeKey: "main",
    provider: "codex",
    model: "",
  });
  assert.equal(switched.session.id, d1.session.id);
  assert.equal(switched.session.provider, "codex");
  assert.equal(switched.session.externalSessionId, null);
  assert.equal(switched.turns.length, 2);

  const reset = await client.resetSession(d1.session.id);
  assert.equal(reset.turns, 0);
  assert.equal(reset.summary, "");
  assert.equal(reset.externalSessionId, null);
});

test("working memory notes API: set, append deduplicates, and list", async () => {
  const empty = await client.note("coder");
  assert.equal(empty.notes, "");

  const set = await client.setNote("coder", "- Always run typecheck before final reply");
  assert.equal(set.handle, "coder");
  assert.match(set.notes, /typecheck/);

  const app1 = await client.appendNote("coder", "- Prefer small focused commits");
  const app2 = await client.appendNote("coder", "- Prefer small focused commits");
  assert.equal(app1.notes, app2.notes);
  assert.equal(app2.notes.split("\n").length, 2);

  const all = await client.notes();
  assert.ok(all.some((n) => n.handle === "coder"));
});

test("routines API: create, toggle, due calculation, run lifecycle, and delete", async () => {
  const r = await client.createRoutine({
    name: "Morning digest",
    agentHandle: "scout",
    prompt: "Summarize overnight commits.",
    scheduleKind: "interval",
    scheduleExpr: "1h",
  });
  assert.equal(r.enabled, true);
  assert.ok(r.nextRunAt);

  const paused = await client.patchRoutine(r.id, { enabled: false });
  assert.equal(paused.enabled, false);
  assert.equal(paused.nextRunAt, null);

  const resumed = await client.patchRoutine(r.id, { enabled: true });
  assert.equal(resumed.enabled, true);
  assert.ok(resumed.nextRunAt);

  const run = await client.startRoutineRun(r.id);
  assert.equal(run.status, "running");

  const post = await client.createPost("Overnight digest: all quiet.", { as: "scout" });
  const finished = await client.finishRoutineRun(r.id, run.id, { ok: true, postId: post.id, summary: "all quiet" });
  assert.equal(finished.lastStatus, "ok");
  assert.equal(finished.lastPostId, post.id);

  const detail = await client.routine(r.id);
  assert.equal(detail.runs.length, 1);
  assert.equal(detail.runs[0]!.postId, post.id);

  await client.deleteRoutine(r.id);
  const list = await client.routines();
  assert.ok(!list.some((x) => x.id === r.id));
});

test("explainers API: creates post with rich explainer attached in feed and thread", async () => {
  const root = await client.createPost("Refactor session storage");
  const created = await client.createExplainer({
    parentId: root.id,
    as: "coder",
    final: true,
    title: "Persistent Session Storage Refactor",
    summary: "Moved session tracking into SQLite with provider-agnostic resume.",
    kind: "architecture",
    stats: { filesChanged: 4, additions: 210, deletions: 35, testsPassed: "120/120" },
    steps: [
      { title: "Add SQLite tables", detail: "Created agent_sessions and agent_session_turns.", status: "added" },
      { title: "Wire runtime", detail: "Added SessionRuntime alongside hc and t3.", status: "done" },
    ],
    sections: [
      { heading: "Key files", body: "Core persistence and dispatcher routing.", files: ["server/sessions.ts", "dispatcher/session-driver.ts"] },
    ],
    diagram: "User Post -> Dispatcher -> SessionDriver -> SQLite",
  });

  assert.equal(created.post.parentId, root.id);
  assert.equal(created.post.explainer?.title, "Persistent Session Storage Refactor");
  assert.equal(created.post.explainer?.steps?.length, 2);

  const thread = await client.thread(root.id);
  const reply = thread.node.replies[0]!.post;
  assert.equal(reply.explainer?.kind, "architecture");
  assert.equal(reply.explainer?.stats?.filesChanged, 4);
  assert.equal(reply.explainer?.diagram, "User Post -> Dispatcher -> SessionDriver -> SQLite");
});

test("agy model parser and normalizer handle spinner output, TSV, and display names", () => {
  const sample = "\r⠋ Fetching available models...\rgemini-4-neon-medium           Gemini 4 Neon (Medium)\nclaude-opus-5-5-high\tClaude Opus 5.5 (High)\ngemini-pro-orchestrator        Orchestrator (Carbon)\n";
  const parsed = parseAgyModelsOutput(sample);
  assert.deepEqual(parsed, [
    { id: "gemini-4-neon-medium", label: "Gemini 4 Neon (Medium)" },
    { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" },
    { id: "gemini-pro-orchestrator", label: "Orchestrator (Carbon)" },
  ]);
  assert.equal(normalizeAgyModel("Gemini 4 Neon (Medium)"), "gemini-4-neon-medium");
  assert.equal(normalizeAgyModel("Claude Opus 5.5 (High)"), "claude-opus-5-5-high");
  assert.equal(normalizeAgyModel("Orchestrator (Carbon)"), "gemini-pro-orchestrator");
  assert.equal(normalizeAgyModel("Orchestrator (Neon)"), "gemini-pro-orchestrator-neon");
  assert.equal(normalizeAgyModel("gemini-4-neon-high"), "gemini-4-neon-high");
});

test("watchAgentsConfig keeps detecting atomic renameSync saves on macOS", async () => {
  const cfgPath = join(dir, "watch-agents.json");
  const base = { maxConcurrent: 2, agents: [] };
  writeAgentsConfig({ ...base, dispatcher: { kind: "agy", model: "gemini-4-neon-low" } }, cfgPath);
  const seen: string[] = [];
  const w = watchAgentsConfig((c) => seen.push(c.dispatcher?.model ?? ""), { path: cfgPath, debounceMs: 25 });
  try {
    writeAgentsConfig({ ...base, dispatcher: { kind: "agy", model: "gemini-4-neon-medium" } }, cfgPath);
    await new Promise((r) => setTimeout(r, 120));
    writeAgentsConfig({ ...base, dispatcher: { kind: "agy", model: "gemini-4-neon-high" } }, cfgPath);
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(w.current().dispatcher?.model, "gemini-4-neon-high");
    assert.ok(seen.includes("gemini-4-neon-medium"));
    assert.ok(seen.includes("gemini-4-neon-high"));
  } finally {
    w.close();
  }
});

test("opening a walkthrough keeps it on Home in chronological order, even after later updates", async () => {
  const root = await client.createPost("Give me a diagram of draft sync");
  const diagram = {
    as: "dispatcher", kind: "walkthrough" as const, final: true,
    title: "Draft sync", body: "Walkthrough · Draft sync", summary: "Two devices share a store.",
    steps: [{ title: "Save", detail: "Write to disk", svg: "<svg/>" }],
  };
  const { post, explainer } = await client.createExplainer({ ...diagram, parentId: root.id });
  const list = async () => (await fetch(client.base + "/api/walkthroughs")).json() as Promise<Array<{ postId: string; seen: boolean }>>;
  const row = async (id: string) => {
    const rows = await (await fetch(client.base + "/api/activity")).json() as Array<{ post: { id: string }; activity: { preview: { id: string; diagramSvg?: string } | null } }>;
    return rows.find(r => r.post.id === id);
  };
  const mark = (id: string) => fetch(client.base + "/api/walkthroughs/" + id + "/seen", { method: "POST" });
  assert.equal((await row(root.id))?.activity.preview?.id, post.id);
  assert.equal((await row(root.id))?.activity.preview?.diagramSvg, "<svg/>");
  assert.equal((await list())[0]?.seen, false);
  assert.equal(JSON.stringify(await list()).includes("<svg"), false);
  assert.equal((await mark("missing")).status, 404);
  assert.ok((await mark(explainer.id)).ok);
  assert.ok((await mark(explainer.id)).ok);
  assert.equal((await row(root.id))?.activity.preview?.id, post.id);
  assert.equal((await list()).find(i => i.postId === post.id)?.seen, true);
  assert.equal((await client.thread(post.id)).node.post.explainer?.id, explainer.id);
  const update = await client.createPost("Can you explain conflicts too?", { parentId: post.id });
  assert.equal((await row(root.id))?.activity.preview?.id, update.id);
  assert.ok(await row(post.id));

  const work = await client.createPost("Implement draft syncing");
  const change = await client.createPost("Sync is ready", { as: "helper", parentId: work.id, final: true });
  const request = await client.createPost("Show me how this works", { parentId: change.id });
  const nested = await client.createExplainer({ ...diagram, parentId: request.id });
  await mark(nested.explainer.id);
  assert.equal((await row(work.id))?.activity.preview?.id, nested.post.id);
  const question = await client.createPost("Which device?", { parentId: work.id, as: "helper", attention: "ask" });
  const next = await client.createExplainer({ ...diagram, parentId: request.id });
  await mark(next.explainer.id);
  assert.equal((await row(work.id))?.activity.preview?.id, question.id);
});
