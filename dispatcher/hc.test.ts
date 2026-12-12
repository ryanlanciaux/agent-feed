import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { blockedStartupReason, isTrustFolderPrompt, keysForStartupDialog, kindCommand, parseHcStatus, resolveAgentCwd } from "./hc.ts";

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
   /home/user/agent-feed/bin/feed reply 0000000000001 --final "Hey @human!"

Run this command?
> 1. Yes, run command
  2. Yes, and always allow in this conversation for commands that start with '/home/user/agent-feed/bin/feed'
  3. Yes, and always allow for commands that start with '/home/user/agent-feed/bin/feed' (Persist to settings.json)
  4. No, cancel
`;
  assert.deepEqual(keysForStartupDialog(screen), ["down", "enter"]);
  assert.equal(keysForStartupDialog("Run this command?\n/usr/bin/rm -rf /"), null);
});


const TRUST_SCREEN = `
 Accessing workspace:

 /tmp/demo-app

 Quick safety check: Is this a project you created or one you trust?

 ❯ No, exit
   Yes, I trust this folder

 Enter to confirm · Esc to cancel
`;

test("keysForStartupDialog does not auto-accept Claude folder trust", () => {
  assert.equal(keysForStartupDialog(TRUST_SCREEN), null);
  assert.equal(isTrustFolderPrompt(TRUST_SCREEN), true);
  assert.equal(isTrustFolderPrompt("Hooks need review"), false);
});

test("blockedStartupReason tells you to trust the folder once", () => {
  const reason = blockedStartupReason({
    handle: "coder",
    cwd: "/tmp/demo-app",
    screen: TRUST_SCREEN,
    userName: "developer",
  });
  assert.match(reason, /trust the folder \/tmp\/demo-app once/);
  assert.match(reason, /hc attach coder/);
  assert.match(reason, /Yes, I trust this folder/);
  const other = blockedStartupReason({ handle: "coder", screen: "something else", userName: "developer" });
  assert.match(other, /hc attach coder/);
  assert.doesNotMatch(other, /trust the folder/);
});

test("resolveAgentCwd uses FEED_PROJECTS_DIR when cwd is missing", () => {
  const dir = mkdtempSync(join(tmpdir(), "af-cwd-"));
  const root = join(dir, "projects");
  mkdirSync(root);
  mkdirSync(join(root, "repo"));
  const prev = process.env.FEED_PROJECTS_DIR;
  process.env.FEED_PROJECTS_DIR = root;
  try {
    assert.equal(resolveAgentCwd(undefined), resolve(root));
    assert.equal(resolveAgentCwd(""), resolve(root));
    assert.equal(resolveAgentCwd("   "), resolve(root));
    assert.equal(resolveAgentCwd(join(root, "repo")), resolve(join(root, "repo")));
    const outside = join(dir, "outside");
    mkdirSync(outside);
    assert.throws(() => resolveAgentCwd(outside), /REFUSED: cwd must be under/);
  } finally {
    if (prev === undefined) delete process.env.FEED_PROJECTS_DIR;
    else process.env.FEED_PROJECTS_DIR = prev;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveAgentCwd explains a missing FEED_PROJECTS_DIR", () => {
  const missing = join(tmpdir(), "af-cwd-missing-does-not-exist");
  const prev = process.env.FEED_PROJECTS_DIR;
  process.env.FEED_PROJECTS_DIR = missing;
  try {
    assert.throws(() => resolveAgentCwd(undefined), /FEED_PROJECTS_DIR does not exist/);
  } finally {
    if (prev === undefined) delete process.env.FEED_PROJECTS_DIR;
    else process.env.FEED_PROJECTS_DIR = prev;
  }
});

test("kindCommand passes unattended flags for claude, grok, codex, and agy (and respects FEED_UNATTENDED=0)", () => {
  const base = { handle: "w", name: "W", avatar: "🤖", color: "#fff", role: "Work", enabled: true, routable: true };
  const env = { feedAs: "w", feedUrl: "http://127.0.0.1:5361", path: "/usr/bin" };
  const prev = process.env.FEED_UNATTENDED;
  try {
    delete process.env.FEED_UNATTENDED;
    assert.ok(kindCommand({ ...base, kind: "claude", model: "sonnet" }, "hi", env).includes("--dangerously-skip-permissions"));
    assert.ok(kindCommand({ ...base, kind: "grok", model: "grok-4.6" }, "hi", env).includes("--always-approve"));
    assert.ok(kindCommand({ ...base, kind: "codex", model: "" }, "hi", env).includes("--dangerously-bypass-approvals-and-sandbox"));
    const agyCmd = kindCommand({ ...base, kind: "agy", model: "Gemini 4 Neon (Medium)" }, "hi", env);
    assert.ok(agyCmd.includes("--dangerously-skip-permissions"));
    assert.ok(agyCmd.includes("gemini-4-neon-medium"));

    process.env.FEED_UNATTENDED = "0";
    assert.ok(!kindCommand({ ...base, kind: "claude", model: "sonnet" }, "hi", env).includes("--dangerously-skip-permissions"));
    assert.ok(!kindCommand({ ...base, kind: "grok", model: "grok-4.6" }, "hi", env).includes("--always-approve"));
    assert.ok(!kindCommand({ ...base, kind: "codex", model: "" }, "hi", env).includes("--dangerously-bypass-approvals-and-sandbox"));
    assert.ok(!kindCommand({ ...base, kind: "agy", model: "" }, "hi", env).includes("--dangerously-skip-permissions"));
  } finally {
    if (prev === undefined) delete process.env.FEED_UNATTENDED;
    else process.env.FEED_UNATTENDED = prev;
  }
});
