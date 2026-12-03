import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { encodeAgentsConfig, parseAgentsConfig, type AgentsConfig, type AgentsRoster } from "../src/shared/agents.ts";
import { createFeedApp, type FeedApp } from "./app.ts";

const starter: AgentsConfig = {
  maxConcurrent: 3,
  agents: [
    {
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
    },
  ],
};

let app: FeedApp;
let base: string;
let dir: string;
let agentsPath: string;

before(async () => {
  process.env.FEED_SKIP_KIND_PROBE = "1";
  dir = mkdtempSync(join(tmpdir(), "feed-agents-test-"));
  agentsPath = join(dir, "agents.json");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(agentsPath, encodeAgentsConfig(starter));
  app = createFeedApp({ dbPath: join(dir, "t.db"), agentsPath });
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

after(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
  delete process.env.FEED_SKIP_KIND_PROBE;
});

async function req<T>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const r = await fetch(base + path, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}),
  });
  return { status: r.status, data: (await r.json()) as T };
}

test("GET /api/agents returns the config and an hc name for each agent", async () => {
  const { status, data } = await req<AgentsRoster>("GET", "/api/agents");
  assert.equal(status, 200);
  assert.equal(data.config.agents[0]!.handle, "architect");
  assert.equal(data.agents[0]!.hcName, "architect");
  assert.equal(data.agents[0]!.kind, "claude");
});

test("POST, PATCH, DELETE write the same config file the dispatcher reads", async () => {
  const coder = {
    handle: "coder",
    name: "Coder",
    avatar: "C",
    color: "#1d9bf0",
    kind: "claude",
    model: "sonnet",
    role: "Write code.",
    cwd: "~/projects",
    enabled: true,
    routable: true,
  };
  const created = await req<AgentsRoster>("POST", "/api/agents", coder);
  assert.equal(created.status, 201);
  assert.ok(created.data.config.agents.some((a) => a.handle === "coder"));
  const onDisk = parseAgentsConfig(readFileSync(agentsPath, "utf8"));
  assert.ok(onDisk.agents.some((a) => a.handle === "coder"));

  const patched = await req<AgentsRoster>("PATCH", "/api/agents/coder", { enabled: false, routable: false });
  assert.equal(patched.status, 200);
  const after = patched.data.config.agents.find((a) => a.handle === "coder")!;
  assert.equal(after.enabled, false);
  assert.equal(after.routable, false);

  const removed = await req<AgentsRoster>("DELETE", "/api/agents/coder");
  assert.equal(removed.status, 200);
  assert.ok(!removed.data.config.agents.some((a) => a.handle === "coder"));
  assert.ok(!parseAgentsConfig(readFileSync(agentsPath, "utf8")).agents.some((a) => a.handle === "coder"));
});

test("PUT rejects invalid config and leaves the file unchanged", async () => {
  const before = readFileSync(agentsPath, "utf8");
  const bad = await req<{ error: string }>("PUT", "/api/agents", { maxConcurrent: 3, agents: [{ ...starter.agents[0], handle: "human" }] });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /reserved/);
  assert.equal(readFileSync(agentsPath, "utf8"), before);
});
