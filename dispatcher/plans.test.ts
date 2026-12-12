import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createFeedApp, type FeedApp } from "../server/app.ts";
import type { AgentsConfig, ConfiguredAgent } from "../src/shared/agents.ts";
import { FeedClient, type FeedPost } from "./client.ts";
import { Dispatcher, dispatcherPrompt } from "./core.ts";
import { loadOwned, saveOwned, type OwnedAgent } from "./herdr.ts";
import { createPlan, loadPlans, stepTask, workingDiff } from "./plans.ts";
import { T3Runtime, type AgentRuntime, type Runtimes } from "./runtime.ts";
import { T3Cli } from "./t3.ts";
import { FakeT3 } from "./t3fake.ts";

let app: FeedApp;
let client: FeedClient;
let dir: string;
let repo: string;
let fake: FakeT3;
let hcStarts: string[];

const agent = (handle: string, over: Partial<ConfiguredAgent> = {}): ConfiguredAgent => ({
  handle,
  name: handle,
  avatar: "🤖",
  color: "#1d9bf0",
  kind: "claude",
  model: "sonnet",
  role: `You are @${handle}.`,
  cwd: repo,
  enabled: true,
  routable: true,
  ...over,
});

let cfg: AgentsConfig;

const fakeHc = (): AgentRuntime => ({
  name: "hc",
  async start(req) {
    hcStarts.push(req.agent.handle);
    const now = new Date().toISOString();
    const rec: OwnedAgent = { name: req.agent.handle, herdrName: req.agent.handle, paneId: "hc:1", tabId: req.agent.handle, workspaceId: "hc", parentId: req.parentId, model: "sonnet", cwd: req.agent.cwd ?? "", createdAt: now, lastActive: now, runtime: "hc", ...(req.planId ? { planId: req.planId, stepIndex: req.stepIndex } : {}) };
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

const runtimes = (): Runtimes => ({ t3: new T3Runtime(new T3Cli(fake.exec), { startProbeMs: 5, pollMs: 1 }), hc: fakeHc() });
const quiet = () => {};
const dispatcher = () => new Dispatcher({ client, log: quiet, getConfig: () => cfg, runtimes: runtimes() });

async function ask(d: Dispatcher, body: string, parentId?: string): Promise<FeedPost> {
  const post = (await client.createPost(body, { as: "human", ...(parentId ? { parentId } : {}) })) as FeedPost;
  d.enqueue(post);
  await d.idle();
  return post;
}

/** Every post in the thread under `rootId`, oldest first, as "@handle: body". */
async function transcript(rootId: string): Promise<string[]> {
  const t = await client.thread(rootId);
  const out: Array<{ at: string; line: string }> = [];
  const walk = (n: { post: FeedPost; replies: ReadonlyArray<unknown> }) => {
    out.push({ at: n.post.createdAt, line: `@${n.post.author.handle}: ${n.post.body}` });
    for (const r of n.replies) walk(r as { post: FeedPost; replies: ReadonlyArray<unknown> });
  };
  walk(t.node as unknown as { post: FeedPost; replies: ReadonlyArray<unknown> });
  return out.sort((a, b) => a.at.localeCompare(b.at)).map((o) => o.line);
}

const startedHandles = () => [...fake.threads.values()].map((t) => t.title.split(" ")[0]);

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "feed-plans-test-"));
  repo = join(dir, "projects/repo");
  mkdirSync(repo, { recursive: true });
  const git = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { stdio: "ignore" });
  git("init", "-q");
  writeFileSync(join(repo, "README.md"), "hi\n");
  git("add", "README.md");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
  Object.assign(process.env, {
    FEED_STATE_DIR: join(dir, "state"),
    FEED_PROJECTS_DIR: join(dir, "projects"),
    FEED_HC_BIN: join(dir, "no-hc"),
    FEED_HERDR_BIN: join(dir, "no-herdr"),
    FEED_T3_WEB_URL: "http://t3.local:3773",
  });
  app = createFeedApp({ dbPath: join(dir, "t.db") });
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
  client = new FeedClient(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}`);
});

after(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  rmSync(join(dir, "state"), { recursive: true, force: true });
  rmSync(join(repo, "hello.txt"), { force: true });
  fake = new FakeT3();
  hcStarts = [];
  cfg = { maxConcurrent: 3, runtime: "t3", agents: [agent("coder"), agent("reviewer", { kind: "grok", model: "grok-4.6" }), agent("researcher", { kind: "grok", model: "grok-4.6" }), agent("neon", { kind: "agy", model: "" })] };
});

test("multi-tag: coder then reviewer; reviewer starts only after coder finishes and gets its reply and diff", async () => {
  const d = dispatcher();
  const post = await ask(d, "@coder add hello.txt and @reviewer review it");
  const plan = loadPlans()[0]!;
  assert.deepEqual(plan.steps.map((s) => [s.handle, s.dependsOn, s.status]), [["coder", [], "running"], ["reviewer", [1], "pending"]]);
  assert.deepEqual(startedHandles(), ["@coder"]);
  await d.pulse();
  assert.deepEqual(startedHandles(), ["@coder"], "reviewer waits while coder runs");

  writeFileSync(join(repo, "hello.txt"), "hello\n");
  fake.finish("mcp:t1", "Added hello.txt with one line.");
  await d.pulse();
  assert.deepEqual(startedHandles(), ["@coder", "@reviewer"]);
  const reviewerPrompt = fake.threads.get("mcp:t2")!.messages[0]!.text;
  assert.match(reviewerPrompt, /Added hello\.txt with one line\./);
  assert.match(reviewerPrompt, /\+hello/);
  assert.match(reviewerPrompt, /--as reviewer/);

  fake.finish("mcp:t2", "Looks good: hello.txt has one line.");
  await d.pulse();
  const lines = await transcript(post.id);
  const idx = (re: RegExp) => lines.findIndex((l) => re.test(l));
  assert.ok(idx(/^@dispatcher: Plan:\n1\. @coder add hello\.txt\n2\. @reviewer review it \(after 1\)/) > 0);
  assert.ok(idx(/^@dispatcher: Step 1\/2: @coder is on it in T3: http:\/\/t3\.local:3773\//) > 0);
  const coderReply = idx(/^@coder: Added hello\.txt/);
  const coderDone = idx(/^@dispatcher: Step 1\/2 @coder finished/);
  const reviewerStart = idx(/^@dispatcher: Step 2\/2: @reviewer is on it in T3/);
  const reviewerReply = idx(/^@reviewer: Looks good/);
  const planDone = idx(/^@dispatcher: Plan finished:/);
  assert.ok(coderReply > 0 && coderDone > coderReply && reviewerStart > coderDone && reviewerReply > reviewerStart && planDone > reviewerReply, lines.join("\n"));
  assert.equal(loadPlans()[0]!.status, "done");
  assert.equal(loadOwned().coder?.t3RunId, null);
});

test("multi-tag parallel: both start at once; maxConcurrent=1 runs them one after the other", async () => {
  const d = dispatcher();
  await ask(d, "@coder fix the header and meanwhile @researcher look up the API docs");
  assert.deepEqual(loadPlans()[0]!.steps.map((s) => s.dependsOn), [[], []]);
  assert.deepEqual(startedHandles(), ["@coder", "@researcher"]);

  rmSync(join(dir, "state"), { recursive: true, force: true });
  fake = new FakeT3();
  cfg = { ...cfg, maxConcurrent: 1 };
  const d1 = dispatcher();
  await ask(d1, "@coder fix the header and meanwhile @researcher look up the API docs");
  assert.deepEqual(startedHandles(), ["@coder"]);
  fake.finish("mcp:t1", "fixed");
  await d1.pulse();
  assert.deepEqual(startedHandles(), ["@coder", "@researcher"]);
});

test("a failed step skips the steps that depend on it", async () => {
  const d = dispatcher();
  const post = await ask(d, "@coder add hello.txt and then @reviewer review it");
  fake.finish("mcp:t1", "I hit an error.", "failed");
  await d.pulse();
  assert.deepEqual(startedHandles(), ["@coder"]);
  const plan = loadPlans()[0]!;
  assert.deepEqual(plan.steps.map((s) => s.status), ["failed", "skipped"]);
  assert.equal(plan.status, "failed");
  const lines = await transcript(post.id);
  assert.ok(lines.some((l) => /Step 2\/2 @reviewer skipped: step 1 failed/.test(l)));
  assert.ok(lines.some((l) => /Plan ended with problems/.test(l)));
});

test("plan state survives a dispatcher restart", async () => {
  const d = dispatcher();
  await ask(d, "@coder add hello.txt and @reviewer review it");
  fake.finish("mcp:t1", "done");
  const restarted = dispatcher();
  await restarted.pulse();
  assert.deepEqual(startedHandles(), ["@coder", "@reviewer"]);
});

test("no duplicate: an agent that posted itself gets no fallback post", async () => {
  const d = dispatcher();
  const post = await ask(d, "@coder say hi");
  assert.equal(loadPlans().length, 0, "single mention is not a plan");
  await client.createPost("hi from coder", { as: "coder", parentId: post.id, final: true });
  fake.finish("mcp:t1", "hi from coder (assistant text)");
  await d.pulse();
  const lines = await transcript(post.id);
  assert.equal(lines.filter((l) => l.startsWith("@coder:")).length, 1);
});

test("single mention runs on T3 and a silent agent's last message is posted as that agent", async () => {
  const d = dispatcher();
  const post = await ask(d, "@reviewer what is 2+2?");
  const t = fake.threads.get("mcp:t1")!;
  assert.equal(t.provider, "grok");
  assert.equal(t.model, "grok-4.6");
  fake.finish("mcp:t1", "4");
  await d.pulse();
  const thread = await client.thread(post.id);
  const reply = thread.node.replies.find((n) => n.post.author.handle === "reviewer");
  assert.equal(reply?.post.body, "4");
  const author = (await client.authors()).find((a) => a.handle === "reviewer")!;
  assert.equal(author.status, "idle");
  assert.equal(author.t3Url, "http://t3.local:3773/threads/env-1/mcp%3At1");
});

test("the user's reply to a live T3 agent goes to its thread as the next turn", async () => {
  const d = dispatcher();
  const post = await ask(d, "@coder say hi");
  fake.finish("mcp:t1", "hi");
  await d.pulse();
  const agentReply = (await client.thread(post.id)).node.replies.find((n) => n.post.author.handle === "coder")!.post;
  await ask(d, "now say bye", agentReply.id);
  const send = fake.calls.find((c) => c[1] === "send");
  assert.ok(send && send.includes("mcp:t1"));
  assert.equal(fake.threads.size, 1, "no new thread for a reply");
  assert.match(fake.threads.get("mcp:t1")!.messages.at(-1)!.text, /now say bye/);
  assert.ok(loadOwned().coder?.t3RunId);
});

test("agy stays on hc inside a plan", async () => {
  const d = dispatcher();
  await ask(d, "@neon draft the copy and then @reviewer review it");
  assert.deepEqual(hcStarts, ["neon"]);
  assert.equal(fake.threads.size, 0);
  const plan = loadPlans()[0]!;
  // hc steps end on the agent's --final post.
  await client.createPost("copy drafted", { as: "neon", parentId: plan.planPostId, final: true });
  d.onEvent({ type: "post.created", post: (await client.thread(plan.planPostId)).node.replies.at(-1)!.post } as never);
  await d.pulse();
  assert.equal(loadPlans()[0]!.steps[0]!.status, "done");
  assert.deepEqual(startedHandles(), ["@reviewer"]);
  assert.match(fake.threads.get("mcp:t1")!.messages[0]!.text, /copy drafted/);
});

test("a plan the dispatcher submits (feed plan) is picked up by the pulse", async () => {
  const d = dispatcher();
  const post = (await client.createPost("@coder and @researcher sort out the login bug", { as: "human" })) as FeedPost;
  await createPlan(client, { postId: post.id, steps: [{ index: 1, handle: "researcher", instruction: "find the cause", dependsOn: [] }, { index: 2, handle: "coder", instruction: "fix it", dependsOn: [1] }], source: "dispatcher" });
  await d.pulse();
  assert.deepEqual(startedHandles(), ["@researcher"]);
});

test("dispatcher prompt asks for feed plan only when the multi-tag order is unclear", () => {
  const post = { id: "p1", body: "@coder and @researcher fix it" } as FeedPost;
  assert.match(dispatcherPrompt(post, "thread", cfg, undefined, ["coder", "researcher"]), /plan --parent p1 '\{"steps"/);
  assert.doesNotMatch(dispatcherPrompt(post, "thread", cfg), /plan --parent/);
});

test("stepTask and workingDiff: untracked files show up, size is capped", () => {
  writeFileSync(join(repo, "hello.txt"), "x".repeat(50));
  const diff = workingDiff(repo, 40);
  assert.match(diff, /diff truncated at 40 chars/);
  assert.equal(workingDiff(dir), "");
  const plan = { id: "p", postId: "r", planPostId: "pp", createdAt: "", status: "running" as const, source: "parser" as const, steps: [
    { index: 1, handle: "coder", instruction: "do", dependsOn: [], status: "done" as const, result: "did it", cwd: repo, diff: "+x" },
    { index: 2, handle: "reviewer", instruction: "review", dependsOn: [1], status: "pending" as const },
  ] };
  const task = stepTask(plan, plan.steps[1]!);
  assert.match(task, /step 2 of 2/);
  assert.match(task, /did it/);
  assert.match(task, /```diff\n\+x\n```/);
  assert.match(task, /Reply under post pp/);
});

test("hold survives restart and release passes the prior result to the next agent", async () => {
  const d = dispatcher();
  await ask(d, "@coder add hello.txt and @reviewer review it");
  const plan = loadPlans()[0]!;
  await ask(d, "/hold @dispatcher", plan.planPostId);
  fake.finish("mcp:t1", "Important context for review");
  await d.pulse();
  const next = dispatcher();
  await next.pulse();
  assert.equal(loadPlans()[0]!.steps[1]!.status, "pending");
  await ask(next, "/release @dispatcher", plan.planPostId);
  assert.equal(loadPlans()[0]!.steps[1]!.status, "running");
  assert.equal(loadPlans()[0]!.steps[0]!.result, "Important context for review");
});

test("explicit handoff overrides a reply to the previous agent", async () => {
  const d = dispatcher();
  const root = await client.createPost("design a small feature");
  const prior = await client.createPost("Hand off to @coder? Implement the design.", { parentId: root.id, as: "reviewer", attention: "ask" });
  await ask(d, "/handoff @coder keep scope small", prior.id);
  assert.deepEqual(Object.keys(loadOwned()), ["coder"]);
  const prompt = fake.threads.get("mcp:t1")!.messages[0]!.text;
  assert.match(prompt, /Implement the design/);
  assert.match(prompt, /keep scope small/);
});
