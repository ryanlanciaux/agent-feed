import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { FeedDb } from "./db.ts";
import { Intelligence } from "./intelligence.ts";
import { Memory } from "./memory.ts";

const off = { provider: "off", model: "" };
const local = (model: string) => ({ provider: "local", model });
const baseUrl = "http://127.0.0.1:9876";
const compatible = { type: "openai-compatible", baseUrl: baseUrl + "/v1/", apiKeyEnv: "FEED_TEST_PROVIDER_KEY" };

function fixture(t: TestContext, providers = {}) {
  const dir = mkdtempSync(join(tmpdir(), "feed-intelligence-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const key of ["FEED_SKIP_EMBED", compatible.apiKeyEnv]) {
    const previous = process.env[key];
    delete process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const file = join(dir, "config.json");
  writeFileSync(file, JSON.stringify({
    providers: { local: { type: "ollama", baseUrl }, ...providers },
    intelligence: { embeddings: local("vector-a"), synthesis: local("auto") },
  }));
  return new Intelligence(file);
}

function select(engine: Intelligence, choices: Partial<Intelligence["preferences"]["intelligence"]>) {
  engine.save({ ...engine.preferences, intelligence: { ...engine.preferences.intelligence, ...choices } });
}

test("config rejects malformed JSON, unsafe endpoints, inline secrets and invalid provider options", t => {
  const { file } = fixture(t);
  writeFileSync(file, "{");
  assert.throws(() => new Intelligence(file), /Invalid JSON/);
  for (const override of [
    { type: "unknown" }, { apiKey: "inline" }, { apiKeyEnv: "bad-key" }, { remoteFor: ["unknown"] },
    { baseUrl: "file:///tmp/example" }, { baseUrl: "https://user:pass@example.invalid" },
    { baseUrl: baseUrl + "?key=inline" }, { baseUrl: baseUrl + "#fragment" },
  ]) {
    writeFileSync(file, JSON.stringify({ providers: { api: { ...compatible, ...override } } }));
    assert.throws(() => new Intelligence(file), { status: 400 });
  }
});

test("invalid choices and weights leave saved and active preferences intact", t => {
  const engine = fixture(t);
  const original = readFileSync(engine.file, "utf8");
  const prefs = structuredClone(engine.preferences);
  for (const embeddings of [
    local("auto"), local("model:cloud"), local("a/../b"), local("https://example.invalid"),
    { provider: "unknown", model: "x" }, { provider: "off", model: "x" },
  ]) assert.throws(() => select(engine, { embeddings }), { status: 400 });
  for (const patch of [{ keyword: 0, semantic: 0 }, { semantic: -1 }, { recency: 101 }, { keyword: NaN }, { extra: 1 }]) {
    assert.throws(() => engine.save({ ...prefs, retrieval: { ...prefs.retrieval, ...patch } }), { status: 400 });
  }
  assert.deepEqual(engine.preferences, prefs);
  assert.equal(readFileSync(engine.file, "utf8"), original);
});

test("remote consent is per capability and provider descriptions omit credentials and endpoints", t => {
  const engine = fixture(t, {
    api: { ...compatible, baseUrl: "https://localhost.example.invalid/v1", remoteFor: ["summaries"] },
  });
  const choice = { provider: "api", model: "tiny" };
  assert.throws(() => select(engine, { synthesis: choice }), { status: 400 });
  assert.throws(() => select(engine, { embeddings: choice }), { status: 400 });
  process.env[compatible.apiKeyEnv] = "dummy-token";
  select(engine, { summaries: choice });
  assert.deepEqual(engine.describe().find(p => p.name === "api"), {
    name: "api", type: compatible.type, remote: true, capabilities: ["summaries"], authenticated: true,
  });
  assert.doesNotMatch(readFileSync(engine.file, "utf8"), /dummy-token/);
  const restored = new Intelligence(engine.file);
  assert.deepEqual(restored.preferences.intelligence.summaries, choice);
  assert.deepEqual(restored.describe(), engine.describe());
  select(engine, { summaries: off });
  assert.throws(() => select(restored, { synthesis: off }), { status: 409 });
  assert.deepEqual(new Intelligence(engine.file).preferences.intelligence.summaries, off);
});

function mockProvider(t: TestContext, ...responses: unknown[]) {
  const calls: { url: string; method: string; auth: string | null; body: Record<string, unknown> }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(new URL(url).origin, baseUrl);
    assert.equal(init.redirect, "error");
    calls.push({
      url, method: init.method!, auth: new Headers(init.headers).get("authorization"),
      body: init.body ? JSON.parse(String(init.body)) : {},
    });
    assert.ok(responses.length, "unexpected request to " + url);
    return Response.json(responses.shift());
  });
  return calls;
}

test("Ollama auto skips cloud, remote and embedding-only models before sending content", async t => {
  const engine = fixture(t);
  const completion = { model_info: {}, capabilities: ["completion"] };
  const calls = mockProvider(t,
    { models: ["big:cloud", "proxy", "vector", "writer"].map(name => ({ name })) },
    { ...completion, remote_host: "https://example.invalid" },
    { model_info: {}, capabilities: ["embedding"] },
    completion,
    { message: { content: '{"ok":true}' } },
    { ...completion, remote_model: "external" },
  );
  const format = { type: "object" };
  assert.equal(await engine.generate("synthesis", "rules", "question", format), '{"ok":true}');
  assert.deepEqual(calls.map(c => [c.method, c.url.slice(baseUrl.length), c.body.model]), [
    ["GET", "/api/tags", undefined], ["POST", "/api/show", "proxy"], ["POST", "/api/show", "vector"],
    ["POST", "/api/show", "writer"], ["POST", "/api/chat", "writer"],
  ]);
  assert.deepEqual(calls[4].body.messages, [{ role: "system", content: "rules" }, { role: "user", content: "question" }]);
  assert.deepEqual(calls[4].body.format, format);
  select(engine, { synthesis: local("proxy") });
  await assert.rejects(engine.generate("synthesis", "rules", "withheld", format), /No compatible local/);
  assert.deepEqual(calls[5].body, { model: "proxy" });
  assert.doesNotMatch(JSON.stringify(calls), /withheld/);
});

test("Ollama normalizes embeddings and rejects inconsistent batches", async t => {
  const engine = fixture(t);
  const info = { model_info: {}, capabilities: ["embedding"] };
  const calls = mockProvider(t, info, { embeddings: [[3, 4], [0, 2]] }, info, { embeddings: [[1], [1, 2]] });
  const embed = engine.embeddings();
  assert.deepEqual(await embed(["abc", ""]), [Float32Array.of(.6, .8), Float32Array.of(0, 1)]);
  assert.equal(calls[1].url, baseUrl + "/api/embed");
  assert.deepEqual(calls[1].body, { model: "vector-a", input: ["abc", " "] });
  await assert.rejects(embed(["a", "b"]), /Invalid vector/);
});

test("OpenAI-compatible adapter requires credentials, restores input order and sends JSON chat", async t => {
  const engine = fixture(t, { api: compatible });
  const choice = { provider: "api", model: "tiny" };
  select(engine, { embeddings: choice, extraction: choice });
  const calls = mockProvider(t,
    { data: [{ index: 1, embedding: [0, 2] }, { index: 0, embedding: [3, 0] }] },
    { choices: [{ message: { content: "{}" } }] },
    { data: [{ index: 1, embedding: [1] }] },
  );
  const embed = engine.embeddings();
  await assert.rejects(embed(["abc"]), /Missing provider credential/);
  assert.equal(calls.length, 0);
  process.env[compatible.apiKeyEnv] = "dummy-token";
  assert.deepEqual(await embed(["a", "b"]), [Float32Array.of(1, 0), Float32Array.of(0, 1)]);
  assert.equal(await engine.generate("extraction", "rules", "question", {}), "{}");
  assert.deepEqual(calls.map(c => c.url), [baseUrl + "/v1/embeddings", baseUrl + "/v1/chat/completions"]);
  assert.ok(calls.every(c => c.auth === "Bearer dummy-token" && c.method === "POST"));
  assert.deepEqual(calls[0].body, { model: "tiny", input: ["a", "b"] });
  assert.deepEqual(calls[1].body.response_format, { type: "json_object" });
  assert.equal(calls[1].body.model, "tiny");
  await assert.rejects(embed(["a"]), /Missing embedding/);
});

function memoryFixture(t: TestContext) {
  const engine = fixture(t);
  const db = new FeedDb(":memory:");
  t.after(() => db.close());
  const memory = new Memory(db.db, engine);
  memory.remember({ type: "fact", name: "Alpha", summary: "First" }, "fact:a");
  return memory;
}

test("memory isolates model dimensions and reuses the original index after switching back", async t => {
  const memory = memoryFixture(t);
  const a = async () => [Float32Array.of(1, 0)];
  const b = async () => [Float32Array.of(0, 0, 1)];
  assert.equal(await memory.embedPending(a), 1);
  select(memory.engine, { embeddings: local("vector-b") });
  assert.equal(memory.indexStatus().pending, 1);
  assert.equal(await memory.embedPending(b), 1);
  assert.equal(memory.indexStatus().dimensions, 3);
  assert.deepEqual(await memory.recallAsync("unrelated", 1, a), []);
  assert.equal((await memory.recallAsync("unrelated", 1, b))[0]?.id, "fact:a");
  select(memory.engine, { embeddings: off });
  assert.equal(memory.indexStatus().indexed, 0);
  assert.deepEqual(memory.pendingEmbeddings(), []);
  select(memory.engine, { embeddings: local("vector-a"), synthesis: off });
  assert.equal(memory.indexStatus().dimensions, 2);
  assert.equal(await memory.embedPending(async () => assert.fail("unexpected reindex")), 0);
  assert.equal((await memory.recallAsync("unrelated", 1, a))[0]?.id, "fact:a");
});

test("dimension changes requeue incompatible rows and stale in-flight batches are discarded", async t => {
  const memory = memoryFixture(t);
  await memory.embedPending(async () => [Float32Array.of(1, 0)]);
  memory.remember({ type: "fact", name: "Beta", summary: "Second" }, "fact:b");
  await memory.embedPending(async () => [Float32Array.of(1, 0, 0)]);
  assert.equal(memory.indexStatus().dimensions, 3);
  assert.deepEqual(memory.pendingEmbeddings().map(p => p.id), ["fact:a"]);
  const pending = memory.embedPending(async () => [Float32Array.of(1, 0, 0)]);
  select(memory.engine, { embeddings: local("vector-b") });
  assert.equal(await pending, 0);
  assert.equal(memory.indexStatus().indexed, 0);
  select(memory.engine, { embeddings: local("vector-a") });
  assert.equal(memory.indexStatus().pending, 1);
});
