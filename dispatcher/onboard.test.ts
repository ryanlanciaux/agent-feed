import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("onboarding uses a solo primary without hc, preserves settings, and diagnoses missing login without exposing CLI output", t => {
  const dir = mkdtempSync(join(tmpdir(), "agent-feed-setup-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = join(dir, "agents.json");
  const codex = join(dir, "codex");
  const guard = join(dir, "guard");
  writeFileSync(guard, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  writeFileSync(codex, '#!/bin/sh\n[ "$*" = "login status" ] || exit 1\necho "Logged in"\n', { mode: 0o700 });
  const run = (...args: string[]) => spawnSync(process.execPath, [resolve(import.meta.dirname, "../scripts/onboard.ts"), ...args], {
    encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, FEED_AGENTS_CONFIG: config,
      FEED_PROJECTS_DIR: join(dir, "my projects"), FEED_CODEX_BIN: codex, FEED_GUARD_BIN: guard, FEED_HC_BIN: join(dir, "missing") },
  });
  assert.equal(run("--check").status, 1);
  assert.equal(existsSync(config), false);
  const setup = run("--provider=codex");
  assert.equal(setup.status, 0, setup.stderr);
  const saved = readFileSync(config, "utf8");
  assert.equal(JSON.parse(saved).pool.mode, "solo");
  assert.equal(JSON.parse(saved).dispatcher.kind, "codex");
  assert.equal(run("--provider=claude").status, 1);
  writeFileSync(codex, "#!/bin/sh\necho private-login-output >&2\nexit 1\n");
  const check = run("--check");
  assert.equal(check.status, 1);
  assert.match(check.stdout, /codex login/);
  assert.doesNotMatch(check.stdout + check.stderr, /private-login-output/);
  assert.equal(readFileSync(config, "utf8"), saved);
});
