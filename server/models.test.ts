import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildModelsCatalog, parseCodexModels, parseGrokModels, parseClaudeModels } from "./models.ts";
import { guard, guardCli } from "../dispatcher/herdr.ts";

const codex = JSON.stringify({ models: [
  { slug: "gpt-example", display_name: "Example", visibility: "list", description: "private" },
  { slug: "internal", visibility: "hide" }, { slug: "--flag", visibility: "list" },
] });
const claude = JSON.stringify({ catalog: { surface: "cc", config: {
  models: [{ id: "claude-test", name: "Test", section: "main" }, { id: "claude-hidden", name: "Hidden", section: "hidden" }],
  provider_alias_targets: { sonnet: { default: "claude-test" } },
} } });

test("catalog parsers keep only visible model IDs and labels", () => {
  assert.deepEqual(parseCodexModels(codex), [{ id: "gpt-example", label: "Example" }]);
  assert.deepEqual(parseClaudeModels(claude).map(m => m.id), ["claude-test", "sonnet"]);
  assert.deepEqual(parseGrokModels("Account info\n * grok-4.7 (default)\r\n - grok-fast\n - grok-fast").map(m => m.id), ["grok-4.7", "grok-fast"]);
});

test("discovered models and explicit host additions work with the built-in guard", async t => {
  const dir = mkdtempSync(join(tmpdir(), "feed-models-"));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; rmSync(dir, { recursive: true, force: true }); });
  const cli = (name: string, output: string) => {
    const path = join(dir, name);
    writeFileSync(path, "#!/bin/sh\ncat <<'EOF'\n" + output + "\nEOF\n", { mode: 0o700 });
    return path;
  };
  delete process.env.FEED_GUARD_BIN;
  Object.assign(process.env, {
    HOME: dir, CODEX_HOME: dir, CLAUDE_CONFIG_DIR: dir,
    FEED_CODEX_BIN: cli("codex", codex), FEED_AGY_BIN: cli("agy", "gemini-4-neon-xhigh\tNeon XHigh"),
    FEED_GROK_BIN: cli("grok", "You are not authenticated.\n * grok-test (default)"),
    FEED_EXTRA_MODELS: "codex:gpt-custom,grok:grok-special,agy:--flag",
  });
  mkdirSync(join(dir, "cache/model-catalog"), { recursive: true });
  writeFileSync(join(dir, "cache/model-catalog/catalog.json"), claude);
  const list = await buildModelsCatalog();
  assert.equal(list.grokLoginRequired, true);
  assert.deepEqual(list.codex.map(m => m.id), ["", "gpt-example", "gpt-custom"]);
  assert.deepEqual(list.agy.map(m => m.id), ["", "gemini-4-neon-xhigh"]);
  assert.equal((await guard("claude-test", [])).code, 0);
  for (const kind of ["grok", "agy", "codex"] as const) {
    for (const m of list[kind]) assert.equal((await guardCli(kind, m.id, join(dir, kind))).code, 0);
  }
  assert.notEqual((await guardCli("codex", "internal", join(dir, "codex"))).code, 0);
  process.env.FEED_AGY_BIN = join(dir, "missing", "agy");
  const absent = await buildModelsCatalog();
  assert.deepEqual(absent.agy.map(m => m.id), [""]);
  assert.equal(absent.sources?.agy, "No catalog available");
});
