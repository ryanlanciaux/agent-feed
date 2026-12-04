import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  AgentsConfigError,
  decideConfiguredRoute,
  encodeAgentsConfig,
  firstMentionedAgent,
  parseAgentsConfig,
  parseMentions,
  type AgentsConfig,
} from "../src/shared/agents.ts";
import { EXAMPLE_AGENTS, loadAgentsConfig, writeAgentsConfig } from "./config.ts";

const sample: AgentsConfig = {
  maxConcurrent: 3,
  agents: [
    {
      handle: "architect",
      name: "Architect",
      avatar: "A",
      color: "#7856ff",
      kind: "claude",
      model: "opus",
      role: "Design systems.",
      cwd: "~/projects",
      enabled: true,
      routable: true,
    },
    {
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
    },
    {
      handle: "neon",
      name: "Neon",
      avatar: "N",
      color: "#794bc4",
      kind: "agy",
      model: "",
      role: "Help out.",
      cwd: "~/projects",
      enabled: false,
      routable: false,
    },
  ],
};

test("parseAgentsConfig accepts a valid starter set and round-trips", () => {
  const parsed = parseAgentsConfig(sample);
  assert.equal(parsed.agents.length, 3);
  const again = parseAgentsConfig(encodeAgentsConfig(parsed));
  assert.deepEqual(again, parsed);
});

test("parseAgentsConfig rejects reserved, duplicate, and bad models", () => {
  assert.throws(() => parseAgentsConfig({ maxConcurrent: 3, agents: [{ ...sample.agents[0]!, handle: "human" }] }), AgentsConfigError);
  assert.throws(
    () => parseAgentsConfig({ maxConcurrent: 3, agents: [sample.agents[0], { ...sample.agents[0]!, name: "Other" }] }),
    /duplicate handle/,
  );
  assert.throws(() => parseAgentsConfig({ maxConcurrent: 3, agents: [{ ...sample.agents[0]!, model: "gpt-x" }] }), /claude model/);
  assert.throws(() => parseAgentsConfig({ maxConcurrent: 9, agents: [] }), AgentsConfigError);
  assert.throws(() => parseAgentsConfig("{"), /not valid JSON/);
});

test("load and write agents config on disk", () => {
  const dir = join(tmpdir(), `af-agents-${process.pid}-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "agents.json");
  writeAgentsConfig(sample, path);
  const loaded = loadAgentsConfig(path);
  assert.deepEqual(loaded, parseAgentsConfig(sample));
  writeFileSync(path, "{");
  assert.throws(() => loadAgentsConfig(path), AgentsConfigError);
});

test("mentions and routing: @mention wins unless a live parent agent is being replied to", () => {
  assert.deepEqual(parseMentions("hi @architect and @coder, also @architect"), ["architect", "coder"]);
  assert.equal(firstMentionedAgent("please look @neon and @coder", sample)?.handle, "coder");
  assert.equal(firstMentionedAgent("hi @neon", sample), undefined);

  const mention = decideConfiguredRoute({
    body: "hey @architect can you look?",
    parent: null,
    liveHandles: new Set(),
    config: sample,
  });
  assert.equal(mention.kind, "mention");
  if (mention.kind === "mention") assert.equal(mention.agent.handle, "architect");

  const forward = decideConfiguredRoute({
    body: "thanks @architect",
    parent: { authorHandle: "coder", authorKind: "agent" },
    liveHandles: new Set(["coder"]),
    config: sample,
  });
  assert.equal(forward.kind, "forward");
  if (forward.kind === "forward") assert.equal(forward.handle, "coder");

  const dispatch = decideConfiguredRoute({
    body: "what's the weather?",
    parent: null,
    liveHandles: new Set(),
    config: sample,
  });
  assert.equal(dispatch.kind, "dispatch");
});

test("checked-in agents.example.json parses and ships Claude and Grok only", () => {
  const cfg = loadAgentsConfig(EXAMPLE_AGENTS());
  const kinds = new Set(cfg.agents.map((a) => a.kind));
  assert.deepEqual([...kinds].sort(), ["claude", "grok"]);
  assert.ok(cfg.agents.some((a) => a.handle === "architect" && a.model === "opus"));
  assert.equal(cfg.maxConcurrent, 3);
  assert.ok(cfg.agents.every((a) => a.cwd === undefined), "example agents should inherit FEED_PROJECTS_DIR");
});

test("parseAgentsConfig treats a missing or blank cwd as unset", () => {
  const { cwd: _drop, ...noCwd } = sample.agents[0]!;
  const parsed = parseAgentsConfig({ maxConcurrent: 3, agents: [noCwd] });
  assert.equal(parsed.agents[0]!.cwd, undefined);
  const blank = parseAgentsConfig({ maxConcurrent: 3, agents: [{ ...sample.agents[0]!, cwd: "   " }] });
  assert.equal(blank.agents[0]!.cwd, undefined);
});
