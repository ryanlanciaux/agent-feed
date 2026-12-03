import { test } from "node:test";
import assert from "node:assert/strict";

import { decideConfiguredRoute, type AgentsConfig, type ConfiguredAgent } from "./agents.ts";
import { formatPlan, parseMultiTag, parsePlanJson, stripCodeAndQuotes } from "./plan.ts";

function agent(handle: string, enabled = true): ConfiguredAgent {
  return {
    handle,
    name: handle,
    avatar: handle[0]!.toUpperCase(),
    color: "#000",
    kind: "claude",
    model: "sonnet",
    role: "Role.",
    cwd: "~/projects",
    enabled,
    routable: true,
  };
}

const config: AgentsConfig = {
  maxConcurrent: 3,
  agents: [agent("coder"), agent("coder-2"), agent("reviewer"), agent("researcher"), agent("neon", false)],
};

function plan(body: string) {
  const r = parseMultiTag(body, config);
  assert.equal(r.kind, "plan", JSON.stringify(r));
  return r.kind === "plan" ? r : (undefined as never);
}

test("sequential via review-like step", () => {
  const r = plan("@coder do the work and @reviewer review it");
  assert.deepEqual(
    r.steps.map((s) => [s.index, s.handle, s.instruction, s.dependsOn]),
    [
      [1, "coder", "do the work", []],
      [2, "reviewer", "review it", [1]],
    ],
  );
});

test("explicit then and preamble", () => {
  const r = plan("Hey team. @coder build the page, then @researcher write up notes");
  assert.equal(r.preamble, "Hey team.");
  assert.deepEqual(r.steps[1]!.dependsOn, [1]);
  assert.equal(r.steps[0]!.instruction, "build the page");
});

test("parallel with a marker", () => {
  const r = plan("@coder fix A and meanwhile @researcher look up B");
  assert.deepEqual(r.steps.map((s) => s.dependsOn), [[], []]);
  assert.equal(r.steps[0]!.instruction, "fix A");
  assert.equal(r.steps[1]!.instruction, "look up B");
});

test("adjacent mentions share an instruction and run in parallel", () => {
  const r = plan("@coder and @coder-2 implement X");
  assert.deepEqual(
    r.steps.map((s) => [s.handle, s.instruction, s.dependsOn]),
    [
      ["coder", "implement X", []],
      ["coder-2", "implement X", []],
    ],
  );
});

test("step after a parallel group depends on all of it", () => {
  const r = plan("@coder and @coder-2 implement X, then @reviewer review");
  assert.deepEqual(r.steps[2]!.dependsOn, [1, 2]);
});

test("single, none", () => {
  assert.deepEqual(parseMultiTag("@coder do it", config), { kind: "single", handle: "coder" });
  assert.deepEqual(parseMultiTag("just words", config), { kind: "none" });
});

test("unknown and disabled handles are plain text", () => {
  assert.deepEqual(parseMultiTag("@nobody and @coder do it", config), { kind: "single", handle: "coder" });
  assert.deepEqual(parseMultiTag("@neon do it", config), { kind: "none" });
  assert.deepEqual(parseMultiTag("@coder ask @neon about it", config), { kind: "single", handle: "coder" });
});

test("mentions in code, fences and quotes are ignored", () => {
  assert.deepEqual(parseMultiTag("@coder run `@reviewer` please", config), { kind: "single", handle: "coder" });
  assert.deepEqual(parseMultiTag("@coder see\n```\n@reviewer review\n```\nthanks", config), { kind: "single", handle: "coder" });
  assert.deepEqual(parseMultiTag("> @reviewer said hi\n@coder fix it", config), { kind: "single", handle: "coder" });
  assert.deepEqual(parseMultiTag("`@coder`", config), { kind: "none" });
});

test("stripCodeAndQuotes preserves length", () => {
  const body = "a `b` c\n> q\n```\nx\n```\nz";
  const out = stripCodeAndQuotes(body);
  assert.equal(out.length, body.length);
  assert.ok(!out.includes("b") && !out.includes("q") && !out.includes("x"));
  assert.ok(out.includes("z"));
});

test("two workers with no hint are ambiguous", () => {
  const r = parseMultiTag("@coder fix the bug @researcher find docs", config);
  assert.equal(r.kind, "ambiguous");
  if (r.kind === "ambiguous") {
    assert.deepEqual(r.handles, ["coder", "researcher"]);
    assert.match(r.reason, /@coder/);
  }
});

test("mentions without any instruction are ambiguous", () => {
  assert.equal(parseMultiTag("@coder @reviewer", config).kind, "ambiguous");
});

test("same handle twice", () => {
  const r = plan("@coder do x, @reviewer review, then @coder fix it");
  assert.deepEqual(
    r.steps.map((s) => [s.handle, s.dependsOn]),
    [
      ["coder", []],
      ["reviewer", [1]],
      ["coder", [2]],
    ],
  );
  assert.deepEqual(parseMultiTag("@coder do it @coder", config), { kind: "single", handle: "coder" });
});

test("marker matching is case-insensitive and whole-word", () => {
  assert.deepEqual(plan("@coder fix A THEN @researcher dig").steps[1]!.dependsOn, [1]);
  assert.equal(parseMultiTag("@coder fix A @researcher thenceforth dig", config).kind, "ambiguous");
});

test("formatPlan", () => {
  const r = plan("@coder do the work and @reviewer review it");
  assert.equal(formatPlan(r.steps), "Plan:\n1. @coder do the work\n2. @reviewer review it (after 1)\n");
  const p = plan("@coder and @coder-2 implement X");
  assert.equal(formatPlan(p.steps), "Plan:\n1. @coder implement X (in parallel)\n2. @coder-2 implement X (in parallel)\n");
  const long = formatPlan([{ index: 1, handle: "coder", instruction: "x".repeat(300), dependsOn: [] }]);
  assert.ok(long.split("\n")[1]!.length < 160);
});

test("parsePlanJson valid", () => {
  const json = { steps: [{ handle: "coder", instruction: "do" }, { handle: "@reviewer", instruction: "review", dependsOn: [1] }] };
  const expected = [
    { index: 1, handle: "coder", instruction: "do", dependsOn: [] },
    { index: 2, handle: "reviewer", instruction: "review", dependsOn: [1] },
  ];
  assert.deepEqual(parsePlanJson(json, config), expected);
  assert.deepEqual(parsePlanJson(JSON.stringify(json), config), expected);
});

test("parsePlanJson errors", () => {
  const s = (handle: string, dependsOn?: number[]) => ({ handle, instruction: "do", ...(dependsOn ? { dependsOn } : {}) });
  assert.throws(() => parsePlanJson("{nope", config), /not valid JSON/);
  assert.throws(() => parsePlanJson({ steps: "x" }, config), /invalid shape/);
  assert.throws(() => parsePlanJson({ steps: [] }, config), /no steps/);
  assert.throws(() => parsePlanJson({ steps: [s("ghost")] }, config), /unknown agent @ghost/);
  assert.throws(() => parsePlanJson({ steps: [s("neon")] }, config), /disabled/);
  assert.throws(() => parsePlanJson({ steps: [s("coder", [1])] }, config), /earlier step/);
  assert.throws(() => parsePlanJson({ steps: [s("coder"), s("coder", [2])] }, config), /earlier step/);
  assert.throws(() => parsePlanJson({ steps: [s("coder"), s("coder", [0])] }, config), /earlier step/);
  assert.throws(() => parsePlanJson({ steps: Array.from({ length: 9 }, () => s("coder")) }, config), /maximum is 8/);
  assert.throws(() => parsePlanJson({ steps: [{ handle: "coder", instruction: "  " }] }, config), /empty instruction/);
});

const route = (body: string, parent: Parameters<typeof decideConfiguredRoute>[0]["parent"] = null, live: string[] = []) =>
  decideConfiguredRoute({ body, parent, liveHandles: new Set(live), config });

test("routing: forward wins over multi-tag body", () => {
  const r = route("@coder do it then @reviewer review", { authorHandle: "researcher", authorKind: "agent" }, ["researcher"]);
  assert.deepEqual(r, { kind: "forward", handle: "researcher" });
});

test("routing: plan, single, untagged, ambiguous", () => {
  const p = route("@coder do the work and @reviewer review it");
  assert.equal(p.kind, "plan");
  const s = route("hey @reviewer look");
  assert.equal(s.kind, "mention");
  if (s.kind === "mention") assert.equal(s.agent.handle, "reviewer");
  assert.deepEqual(route("no tags"), { kind: "dispatch" });
  assert.deepEqual(route("@coder fix @researcher dig"), { kind: "dispatch", planHint: ["coder", "researcher"] });
});
