import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { SCRUB_VARS } from "./herdr.ts";
import { launchPoolRunner } from "./pool-hc.ts";

test("pool rejects invalid job paths before launch", () => {
  assert.throws(() => launchPoolRunner("../bad"), /invalid worker id/);
});

for (const real of [false, true]) {
  test(`pool returns the signalable runner pid (${real ? "real hc" : "stub hc"})`, {
    skip: real && process.env.FEED_TEST_REAL_HC !== "1",
  }, async (t) => {
    const root = mkdtempSync(resolve(tmpdir(), "pool test-"));
    const saved = { ...process.env };
    t.after(() => {
      process.env = saved;
      rmSync(root, { recursive: true, force: true });
    });
    const id = randomBytes(3).toString("hex");
    const dispatcher = resolve(root, "dispatcher");
    mkdirSync(dispatcher);
    // Redirect REPO so even a real hc can only run the dummy.
    copyFileSync(resolve(import.meta.dirname, "pool-hc.ts"), resolve(dispatcher, "pool-hc.ts"));
    for (const file of ["hc.ts", "herdr.ts"]) {
      const url = pathToFileURL(resolve(import.meta.dirname, file)).href;
      writeFileSync(resolve(dispatcher, file), `export * from "${url}"; export const REPO = ${JSON.stringify(root)};`);
    }
    writeFileSync(resolve(dispatcher, "worker-run.ts"), `
      import { writeFileSync } from "node:fs";
      process.on("SIGTERM", () => { writeFileSync("stopped", "yes"); process.exit(0); });
      setTimeout(() => process.exit(1), 8000);
      writeFileSync("report", JSON.stringify({ pid: process.pid, id: process.argv[2], env: process.env }));
    `);
    const secrets = [...SCRUB_VARS, "FEED_WORKER", "FEED_AS", "FEED_WORKER_ID", "FEED_WORKER_OWNER"];
    for (const key of secrets) process.env[key] = "dummy";
    process.env.FEED_STATE_DIR = root;
    process.env.FEED_CODEX_BIN = resolve(root, "dummy codex");
    process.env.FEED_UNATTENDED = "0";
    if (!real) {
      process.env.FEED_HC_BIN = resolve(root, "hc");
      writeFileSync(process.env.FEED_HC_BIN, `#!${process.execPath}
        const assert = require("node:assert/strict");
        const args = process.argv.slice(2);
        assert.deepEqual(args.slice(0, 9), ["run", "--bg", "--rm", "--no-parent", "--no-notify", "--name", "feed-job-${id}", "--cwd", ${JSON.stringify(root)}]);
        for (const key of ${JSON.stringify(secrets)}) {
          assert.equal(process.env[key], undefined);
          process.env[key] = "from-core";
        }
        const [cmd, ...argv] = args.slice(args.indexOf("--") + 1);
        require("node:child_process").spawn(cmd, argv, { detached: true, stdio: "ignore", cwd: args[8] }).unref();
        console.log(JSON.stringify({pid: process.pid}));
      `, { mode: 0o700 });
    }
    const pool = await import(pathToFileURL(resolve(dispatcher, "pool-hc.ts")).href);
    const pid = pool.launchPoolRunner(id);
    async function waitFor(file: string) {
      const path = resolve(root, file);
      for (let i = 0; i < 200 && !existsSync(path); i++) await sleep(10);
      return readFileSync(path, "utf8");
    }
    const report = JSON.parse(await waitFor("report"));
    assert.equal(pid, report.pid);
    process.kill(-pid, "SIGTERM");
    assert.equal(await waitFor("stopped"), "yes");
    assert.equal(report.id, id);
    assert.equal(report.env.FEED_STATE_DIR, root);
    assert.equal(report.env.FEED_CODEX_BIN, process.env.FEED_CODEX_BIN);
    assert.equal(report.env.FEED_UNATTENDED, "0");
    for (const key of secrets) assert.equal(report.env[key], undefined);
    assert.deepEqual(readdirSync(resolve(root, "workers", id)), []);
  });
}
