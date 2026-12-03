import { test } from "node:test";
import assert from "node:assert/strict";
import { keysForStartupDialog, parseHcStatus } from "./hc.ts";

test("parseHcStatus accepts a 7501 record or a plain word", () => {
  assert.equal(parseHcStatus("working"), "working");
  assert.equal(parseHcStatus("idle"), "idle");
  assert.equal(parseHcStatus({ state: "done", app: "claude-code" }), "done");
  assert.equal(parseHcStatus({ state: "working", app: "codex" }), "working");
  assert.equal(parseHcStatus({ state: "idle", kind: "permission" }), "blocked");
  assert.equal(parseHcStatus({ state: "idle", kind: "auth" }), "blocked");
  assert.equal(parseHcStatus({ state: "mystery" }), null);
  assert.equal(parseHcStatus(null), null);
});

test("keysForStartupDialog continues Codex hooks review without trusting hooks", () => {
  const screen = `
  Hooks need review
  2 hooks are new or changed.
  Hooks can run outside the sandbox after you trust them.

› 1. Review hooks
  2. Trust all and continue
  3. Continue without trusting (hooks won't run)

  enter confirm · esc skip
`;
  assert.deepEqual(keysForStartupDialog(screen), ["down", "down", "enter"]);
  assert.equal(keysForStartupDialog("› Ask Codex to do anything"), null);
  assert.equal(keysForStartupDialog("Hooks need review"), null);
});

test("keysForStartupDialog allows the feed CLI in-conversation, and does not persist settings", () => {
  const screen = `
Requesting permission for:
   /home/user/agent-feed/bin/feed reply 0mx4vw61r00di --final "Hey @human!"

Run this command?
> 1. Yes, run command
  2. Yes, and always allow in this conversation for commands that start with '/home/user/agent-feed/bin/feed'
  3. Yes, and always allow for commands that start with '/home/user/agent-feed/bin/feed' (Persist to settings.json)
  4. No, cancel
`;
  assert.deepEqual(keysForStartupDialog(screen), ["down", "enter"]);
  assert.equal(keysForStartupDialog("Run this command?\n/usr/bin/rm -rf /"), null);
});
