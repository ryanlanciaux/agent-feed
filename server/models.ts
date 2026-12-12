import { homedir } from "node:os";
import { resolve } from "node:path";
import { MODEL_ID, type AgentKind, type ModelOption, type ModelsCatalog } from "../src/shared/agents.ts";
import { readFile, readdir, stat } from "node:fs/promises";
import { officialBinIssue, resolveCliBin, run, scrubbedEnv } from "../dispatcher/herdr.ts";

/** Parse `agy models` stdout (strips spinner CR/ANSI sequences and parses `<id>  <label>` rows). */
export function parseAgyModelsOutput(raw: string): ModelOption[] {
  const cleaned = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
  const out: ModelOption[] = [];
  const seen = new Set<string>();
  for (const rawLine of cleaned.split(/\r?\n/)) {
    // Take the final carriage-return segment on lines that started with a spinner.
    const line = (rawLine.split("\r").pop() ?? "").trim();
    if (!line || /fetching available models/i.test(line)) continue;
    const m = line.match(/^([a-z0-9][a-z0-9._-]+)(?:\t+|\s{2,})(.+)$/i);
    if (!m) continue;
    const id = m[1]!.trim();
    const label = m[2]!.trim();
    if (MODEL_ID.test(id) && !seen.has(id)) {
      seen.add(id);
      out.push({ id, label });
    }
  }
  return out;
}

/** Normalize a human display name like "Gemini 4 Neon (Medium)" into an agy CLI ID like "gemini-4-neon-medium". */
export function normalizeAgyModel(input: string, known?: ReadonlyArray<ModelOption>): string {
  const trimmed = input.trim();
  if (!trimmed) return "";
  if (known?.length) {
    const exactId = known.find((m) => m.id.toLowerCase() === trimmed.toLowerCase());
    if (exactId) return exactId.id;
    const exactLabel = known.find((m) => m.label.toLowerCase() === trimmed.toLowerCase());
    if (exactLabel) return exactLabel.id;
  }
  // If it already looks like a slug ID (no spaces or parens), return as-is.
  if (/^[a-z0-9][a-z0-9._-]+$/i.test(trimmed)) return trimmed;
  // Convert display labels like "Gemini 4 Neon (Medium)" -> "gemini-4-neon-medium"
  // and "Claude Opus 5.5 (High)" -> "claude-opus-5-5-high".
  const orchestrator = trimmed.match(/^Orchestrator\s*\(([^)]+)\)$/i);
  if (orchestrator) {
    const tier = orchestrator[1]!.trim().toLowerCase();
    return tier === "carbon" ? "gemini-pro-orchestrator" : `gemini-pro-orchestrator-${tier}`;
  }
  return trimmed
    .toLowerCase()
    .replace(/\./g, "-")
    .replace(/[()]/g, " ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

interface Discovery {
  models: ModelOption[];
  source: string;
  loginRequired?: boolean;
}

const missing = (): Discovery => ({ models: [], source: "No catalog available" });
const cache = new Map<string, { expires: number; value: Promise<Discovery> }>();

function options(rows: ModelOption[]) {
  const unique = new Map<string, ModelOption>();
  for (const { id, label } of rows) {
    if (typeof id !== "string" || !MODEL_ID.test(id) || unique.has(id)) continue;
    const name = typeof label === "string" ? label.replace(/[\u0000-\u001f]/g, "").trim().slice(0, 100) : "";
    unique.set(id, { id, label: name || id });
  }
  return [...unique.values()];
}

export function parseCodexModels(raw: string) {
  const data = JSON.parse(raw);
  if (!Array.isArray(data?.models)) return [];
  return options(data.models.filter((m: any) => m?.visibility === "list")
    .map((m: any) => ({ id: m.slug, label: m.display_name })));
}

export function parseGrokModels(raw: string) {
  return options([...raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").matchAll(/^\s*(?:[-*]\s+)?(grok-[\w.-]+)(?=\s|$)/gmi)]
    .map(m => ({ id: m[1]!, label: m[1]! })));
}

export function parseClaudeModels(raw: string) {
  const { catalog } = JSON.parse(raw);
  if (catalog?.surface !== "cc" || !Array.isArray(catalog.config?.models)) return [];
  const models = options(catalog.config.models.filter((m: any) =>
    typeof m?.name === "string" && m.id?.startsWith("claude-") && ["main", "overflow"].includes(m.section))
    .map((m: any) => ({ id: m.id, label: m.name })));
  for (const [id, target] of Object.entries(catalog.config.provider_alias_targets ?? {})) {
    const match = models.find(m => m.id === (target as {default?: string})?.default);
    if (match && ["opus", "sonnet", "haiku", "fable"].includes(id)) models.push({ id, label: id + " · " + match.label });
  }
  return models;
}

async function claudeCatalog(dir: string): Promise<Discovery> {
  const paths = (await readdir(dir, { withFileTypes: true })).filter(f => f.isFile() && f.name.endsWith(".json"));
  const files = await Promise.all(paths.map(async f => {
    const path = resolve(dir, f.name);
    return { path, info: await stat(path).catch(() => null) };
  }));
  for (const file of files.sort((a,b) => (b.info?.mtimeMs ?? 0) - (a.info?.mtimeMs ?? 0))) {
    if (!file.info || file.info.size > 5_000_000) continue;
    try {
      const models = parseClaudeModels(await readFile(file.path, "utf8"));
      if (models.length) return { models, source: "Claude Code cache" };
    } catch { /* Ignore partial updates and unrelated cache files. */ }
  }
  return missing();
}

async function load(kind: AgentKind, bin: string, dir: string): Promise<Discovery> {
  if (kind === "claude") return claudeCatalog(resolve(dir, "cache/model-catalog"));
  if (officialBinIssue(kind, bin)) return missing();
  const args = kind === "codex" ? ["debug", "models"] : ["models"];
  const r = await run(bin, args, { timeoutMs: 6000, env: scrubbedEnv() });
  if (kind === "codex") {
    if (r.code === 0) {
      try {
        const models = parseCodexModels(r.stdout);
        if (models.length) return { models, source: "Codex CLI" };
      } catch { /* Older versions may lack debug models. */ }
    }
    const models = parseCodexModels(await readFile(resolve(dir, "models_cache.json"), "utf8"));
    return models.length ? { models, source: "Codex cache" } : missing();
  }
  const raw = r.stdout + "\n" + r.stderr;
  if (kind === "grok") {
    const models = parseGrokModels(raw);
    return { models, source: models.length ? "Grok CLI" : "No catalog available", loginRequired: /not authenticated|not logged in/i.test(raw) };
  }
  const models = r.code === 0 ? options(parseAgyModelsOutput(raw)) : [];
  return models.length ? { models, source: "agy CLI" } : missing();
}

function lookup(kind: AgentKind, bin = resolveCliBin(`FEED_${kind.toUpperCase()}_BIN`, kind)) {
  const dir = kind === "claude" ? process.env.CLAUDE_CONFIG_DIR || resolve(homedir(), ".claude") :
    kind === "grok" ? process.env.GROK_HOME || resolve(homedir(), ".grok") :
    process.env.CODEX_HOME || resolve(homedir(), ".codex");
  const key = JSON.stringify([kind, bin, dir]);
  return { key, dir, bin };
}

function discover(kind: AgentKind) {
  const { key, dir, bin } = lookup(kind);
  const previous = cache.get(key);
  if (previous && previous.expires > Date.now()) return previous.value;
  const value = load(kind, bin, dir).catch(missing);
  cache.set(key, { expires: Date.now() + 60_000, value });
  return value;
}

function extras(kind: AgentKind) {
  return options((process.env.FEED_EXTRA_MODELS ?? "").split(",").map(x => x.trim())
    .filter(x => x.startsWith(kind + ":")).map(x => {
      const id = x.slice(kind.length + 1);
      return { id, label: id + " · configured" };
    }));
}

export async function allowedCatalogModel(kind: AgentKind, id: string, bin?: string) {
  if (!MODEL_ID.test(id)) return false;
  if (extras(kind).some(m => m.id === id)) return true;
  // Never run a binary to decide whether it can run. Workers in fresh processes
  // can read the providers' own catalogs without executing an unapproved CLI.
  const { key, dir } = lookup(kind, bin);
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now() && (await cached.value).models.some(m => m.id === id)) return true;
  try {
    if (kind === "claude") return (await claudeCatalog(resolve(dir, "cache/model-catalog"))).models.some(m => m.id === id);
    if (kind === "agy") return false;
    const data = await readFile(resolve(dir, "models_cache.json"), "utf8");
    if (kind === "codex") return parseCodexModels(data).some(m => m.id === id);
    const models = JSON.parse(data)?.models;
    return id.startsWith("grok-") && !!models && Object.hasOwn(models, id);
  } catch { return false; }
}

export async function buildModelsCatalog(): Promise<ModelsCatalog> {
  const [codex, claude, grok, agy] = await Promise.all([discover("codex"), discover("claude"), discover("grok"), discover("agy")]);
  const choices = (kind: AgentKind, found: Discovery) => [
    ...(["codex", "agy"].includes(kind) ? [{ id: "", label: "CLI default" }] : []),
    ...options([...found.models, ...extras(kind)]),
  ];
  return {
    sources: { codex: codex.source, claude: claude.source, grok: grok.source, agy: agy.source },
    grokLoginRequired: !!grok.loginRequired,
    codex: choices("codex", codex), claude: choices("claude", claude),
    grok: choices("grok", grok), agy: choices("agy", agy),
  };
}
