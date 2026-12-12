import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { AgentsConfigError, encodeAgentsConfig, parseAgentsConfig, type AgentsConfig } from "../src/shared/agents.ts";
import { REPO } from "./herdr.ts";

export const EXAMPLE_AGENTS = (repo = REPO): string => resolve(repo, "agents.example.json");

/**
 * Where the agents config lives: FEED_AGENTS_CONFIG, else ./agents.json (gitignored, edited by the Agents settings page).
 * The first time ./agents.json is missing it is seeded from agents.example.json.
 */
export function agentsConfigPath(repo = REPO): string {
  if (process.env.FEED_AGENTS_CONFIG) return resolve(process.env.FEED_AGENTS_CONFIG);
  const path = resolve(repo, "agents.json");
  if (!existsSync(path) && existsSync(EXAMPLE_AGENTS(repo))) copyFileSync(EXAMPLE_AGENTS(repo), path);
  return path;
}

export function loadAgentsConfig(path = agentsConfigPath()): AgentsConfig {
  if (!existsSync(path)) throw new AgentsConfigError([`agents config not found: ${path}`]);
  return parseAgentsConfig(readFileSync(path, "utf8"));
}

export function writeAgentsConfig(config: AgentsConfig, path = agentsConfigPath()): void {
  const text = encodeAgentsConfig(config);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

export interface ConfigWatch {
  current(): AgentsConfig;
  reload(): AgentsConfig;
  close(): void;
}

/** Reloads on file change. Watches the parent directory so atomic renameSync saves keep firing on macOS. Keeps the last good config if a write is temporarily invalid. */
export function watchAgentsConfig(
  onChange: (config: AgentsConfig, source: "load" | "change") => void,
  opts: { path?: string; onError?: (error: Error) => void; debounceMs?: number } = {},
): ConfigWatch {
  const path = opts.path ?? agentsConfigPath();
  const dir = dirname(path);
  const file = basename(path);
  let current = loadAgentsConfig(path);
  onChange(current, "load");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watcher: FSWatcher | undefined;
  const reload = (source: "change" = "change"): AgentsConfig => {
    try {
      const next = loadAgentsConfig(path);
      if (JSON.stringify(next) === JSON.stringify(current)) return current;
      current = next;
      onChange(current, source);
    } catch (e) {
      opts.onError?.(e instanceof Error ? e : new Error(String(e)));
    }
    return current;
  };
  try {
    watcher = watch(dir, { persistent: true }, (_event, filename) => {
      if (filename && String(filename) !== file) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => reload("change"), opts.debounceMs ?? 150);
    });
  } catch (e) {
    opts.onError?.(e instanceof Error ? e : new Error(String(e)));
  }
  return {
    current: () => current,
    reload: () => reload("change"),
    close: () => {
      if (timer) clearTimeout(timer);
      watcher?.close();
    },
  };
}
