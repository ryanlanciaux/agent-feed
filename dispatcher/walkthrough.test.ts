import { test } from "node:test";
import assert from "node:assert/strict";
import { diffRequest, wantsWalkthrough } from "../src/shared/walkthrough.ts";
import { renderWalkthrough } from "./walkthrough.ts";

test("only an explicit walkthrough request changes routing", () => {
  for (const body of ["Show me how this works", "[demo] SHOW ME HOW IT WORKS!", "Thanks! Show me how that works please",
    "Give me a diagram of this", "Could you draw a diagram of the upload flow?", "Diagram this",
    "[demo] Give me a diagram of this", "@coder please make me a sequence diagram for sign in"]) {
    assert.ok(wantsWalkthrough(body), body);
  }
  for (const body of ["Ship it", "Do not give me a diagram of this", "Fix the diagram editor", "Create a diagram editor", "Diagram generation is slow",
    'Add a "Give me a diagram of this" button', "> Give me a diagram of this", "Use `Give me a diagram of this`", "Don't show me how this works", "> Show me how this works", "Use `Show me how this works`", 'Add a "Show me how this works" button']) {
    assert.ok(!wantsWalkthrough(body), body);
  }
});

test("reject incomplete diagrams and embedded markup", () => {
  const one = '// @title Sample\n// @summary Demo\n// @view First :: Start here\nnode a "A"';
  assert.throws(() => renderWalkthrough(one), /2–6/);
  assert.throws(() => renderWalkthrough(one + "\n// @view Second :: Continue\n<svg/>"), /markup/);
});

test("diff requests share the walkthrough route without catching editing tasks", () => {
  assert.equal(diffRequest("Show me an annotated diff of the main points of this change and give me a diagram."), "combined");
  assert.equal(diffRequest("Give me an overview of the diff"), "diff");
  for (const body of ["Show me an annotated diff of the main points of this change and give me a diagram.",
    "Diff overview", "Please give me a diff overview of this", "[demo] Annotate this diff", "Give me a diagram and an annotated diff"]) {
    assert.ok(wantsWalkthrough(body), body);
  }
  for (const body of ["diff.ts is broken", "Create a diff viewer", "Fix this diff", "Don't show me an annotated diff", "> Diff overview",
    "Add an annotated diff button", "Use `Diff overview`", "Diff rendering is slow"]) {
    assert.ok(!wantsWalkthrough(body), body);
  }
});
