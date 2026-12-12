import { test } from "node:test";
import assert from "node:assert/strict";
import { command, recallIntent } from "./controls.ts";
import { completion } from "./completion.ts";
import { matchProject } from "./ontology.ts";

test("recall uses questions about past work and leaves explicit assignments alone", () => {
  assert.ok(recallIntent("I asked for an update to this project"));
  assert.ok(recallIntent("Where did we change sync?"));
  assert.ok(!recallIntent("Fix sync"));
  assert.ok(!recallIntent("Where did we change sync @coder?"));
  assert.equal(command("tell them to /stop @coder"), null);
  assert.deepEqual(command("/handoff @coder implement this"), { action: "handoff", handle: "coder", note: "implement this" });
});

test("project prefix wins over a second name in the instruction", () => {
  const projects = ["alpha", "beta"].map(name => ({ name, id: name, path: "", summary: "", aliases: [] }));
  assert.equal(matchProject("[alpha] compare with beta", projects)?.name, "alpha");
});

test("completion preserves failed verification and never invents test counts", () => {
  assert.deepEqual(completion("Added login\nChecks — 2 failed\nReview — cookie lifetime"), {
    outcome: "Added login", checks: "2 failed", review: "cookie lifetime", files: null,
  });
  assert.equal(completion("Fixed it").checks, "");
});
