import { homedir } from "node:os";
import { resolve } from "node:path";
import type { ModelOption, ModelsCatalog } from "../src/shared/agents.ts";
import { run, scrubbedEnv } from "../dispatcher/herdr.ts";

const CLAUDE_OPTIONS: ReadonlyArray<ModelOption> = [
  { id: "opus", label: "Claude Opus (default alias)" },
  { id: "sonnet", label: "Claude Sonnet (default alias)" },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
  { id: "fable", label: "Fable" },
];

const GROK_OPTIONS: ReadonlyArray<ModelOption> = [
  { id: "grok-4.6", label: "Grok 4.6" },
  { id: "grok-4.7", label: "Grok 4.7" },
];

const CODEX_OPTIONS: ReadonlyArray<ModelOption> = [
  { id: "", label: "CLI default" },
  { id: "gpt-6.3-astra", label: "GPT-6.3-Astra" },
  { id: "gpt-5.3-codex", label: "GPT-5.3 Codex" },
  { id: "gpt-5.2-codex", label: "GPT-5.2 Codex" },
  { id: "gpt-5-codex-mini", label: "GPT-5 Codex Mini" },
  { id: "o4-mini", label: "o4-mini" },
];

const AGY_FALLBACK: ReadonlyArray<ModelOption> = [
  { id: "", label: "CLI default" },
  { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
  { id: "gemini-4-neon-medium", label: "Gemini 4 Neon (Medium)" },
  { id: "gemini-4-neon-low", label: "Gemini 4 Neon (Low)" },
  { id: "gemini-4-carbon-high", label: "Gemini 4 Carbon (High)" },
  { id: "gemini-4-carbon-medium", label: "Gemini 4 Carbon (Medium)" },
  { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" },
  { id: "claude-sonnet-5-5-high", label: "Claude Sonnet 5.5 (High)" },
];

/** Parse `agy models` stdout (strips spinner CR/ANSI sequences and parses `<id>  <label>` rows). */
export function parseAgyModelsOutput(raw: string): ModelOption[] {
  const cleaned = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
  const out: ModelOption[] = [];
  const seen = new Set<string>();
  for (const rawLine of cleaned.split("\n")) {
    // Take the final carriage-return segment on lines that started with a spinner.
    const line = (rawLine.split("\r").pop() ?? "").trim();
    if (!line || /fetching available models/i.test(line)) continue;
    const m = line.match(/^([a-z0-9][a-z0-9._-]+)(?:\t+|\s{2,})(.+)$/i);
    if (!m) continue;
    const id = m[1]!.trim();
    const label = m[2]!.trim();
    if (!seen.has(id)) {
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

let cachedAgy: { at: number; models: ReadonlyArray<ModelOption> } | null = null;
const CACHE_TTL_MS = 5 * 60_000;

export async function discoverAgyModels(): Promise<ReadonlyArray<ModelOption>> {
  if (cachedAgy && Date.now() - cachedAgy.at < CACHE_TTL_MS) return cachedAgy.models;
  const bin = process.env.FEED_AGY_BIN ?? resolve(homedir(), ".local/bin/agy");
  try {
    const r = await run(bin, ["models"], { timeoutMs: 12_000, env: scrubbedEnv() });
    if (r.code === 0) {
      const parsed = parseAgyModelsOutput(`${r.stdout}\n${r.stderr}`);
      if (parsed.length) {
        const models: ModelOption[] = [{ id: "", label: "CLI default" }, ...parsed];
        cachedAgy = { at: Date.now(), models };
        return models;
      }
    }
  } catch {
    // fall through to fallback list
  }
  return AGY_FALLBACK;
}

export async function buildModelsCatalog(): Promise<ModelsCatalog> {
  const agy = await discoverAgyModels();
  return {
    claude: CLAUDE_OPTIONS,
    grok: GROK_OPTIONS,
    codex: CODEX_OPTIONS,
    agy,
  };
}
