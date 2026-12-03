import type { IncomingMessage, ServerResponse } from "node:http";
import { loadAgentsConfig } from "../dispatcher/config.ts";
import { HttpError } from "./db.ts";
import { embedder, EMBED_MODEL } from "./embed.ts";
import { Memory } from "./memory.ts";
import { scanProjects } from "./seed.ts";
import { ENTITY_TYPES, RememberRequest, type EntityType } from "../src/shared/ontology.ts";
import { Schema } from "effect";

export function memoryStatus(memory: Memory): Record<string, unknown> {
  return { model: EMBED_MODEL, skip: process.env.FEED_SKIP_EMBED === "1", ...memory.counts() };
}

export async function handleMemoryRequest(
  memory: Memory,
  method: string,
  path: string,
  url: URL,
  req: IncomingMessage,
  readJson: (req: IncomingMessage) => Promise<Record<string, unknown>>,
  send: (res: ServerResponse, status: number, data: unknown) => void,
  res: ServerResponse,
): Promise<boolean> {
  if (path === "/api/memory" && method === "GET") {
    const typeRaw = url.searchParams.get("type");
    const type = typeRaw && ENTITY_TYPES.includes(typeRaw as EntityType) ? (typeRaw as EntityType) : undefined;
    const q = (url.searchParams.get("q") ?? "").trim();
    if (q) {
      const hits = await memory.recallAsync(q, Number(url.searchParams.get("n") ?? 20), embedder());
      return send(res, 200, { query: q, hits, entities: hits.filter((h) => h.kind === "entity").map((h) => memory.view(h.id)).filter(Boolean) }), true;
    }
    return send(res, 200, { entities: memory.list(type), catalog: memory.catalog(), status: memoryStatus(memory) }), true;
  }

  if (path === "/api/memory/catalog" && method === "GET") {
    return send(res, 200, { catalog: memory.catalog() }), true;
  }

  if (path === "/api/memory/status" && method === "GET") {
    return send(res, 200, memoryStatus(memory)), true;
  }

  if (path === "/api/memory/refresh" && method === "POST") {
    const catalog = refreshMemory(memory);
    return send(res, 200, { catalog, status: memoryStatus(memory) }), true;
  }

  if (path === "/api/recall" && method === "GET") {
    const q = (url.searchParams.get("q") ?? "").trim();
    if (!q) throw new HttpError(400, "q is required");
    const n = Number(url.searchParams.get("n") ?? 8);
    const hits = await memory.recallAsync(q, n, embedder());
    return send(res, 200, { query: q, hits }), true;
  }

  if (path === "/api/remember" && method === "POST") {
    const body = await readJson(req);
    let parsed: RememberRequest;
    try {
      parsed = Schema.decodeUnknownSync(RememberRequest)(body);
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "invalid remember body");
    }
    const view = memory.remember(parsed);
    return send(res, 201, { entity: view }), true;
  }

  const em = path.match(/^\/api\/entities\/(.+)$/);
  if (em && method === "GET") {
    const view = memory.view(decodeURIComponent(em[1]!));
    if (!view) throw new HttpError(404, "entity not found");
    return send(res, 200, { entity: view }), true;
  }

  return false;
}

export function refreshMemory(memory: Memory, agentsPath?: string): ReturnType<Memory["catalog"]> {
  const catalog = memory.seedProjects(scanProjects());
  try {
    memory.seedAgents(loadAgentsConfig(agentsPath));
  } catch (e) {
    console.error("[memory] seed agents:", e instanceof Error ? e.message : e);
  }
  return catalog;
}

export function startMemoryJobs(
  memory: Memory,
  opts: { agentsPath?: string } = {},
): { close: () => void } {
  let stopped = false;
  const runSeed = () => {
    if (stopped) return;
    try {
      const catalog = refreshMemory(memory, opts.agentsPath);
      console.log(`[memory] seeded ${catalog.length} projects, ${memory.counts().entities} entities`);
    } catch (e) {
      console.error("[memory] seed failed:", e instanceof Error ? e.message : e);
    }
  };
  const runEmbed = () => {
    if (stopped) return;
    memory
      .embedPending(embedder(), 6)
      .then((n) => {
        if (n) console.log(`[memory] embedded ${n} item(s)`);
      })
      .catch((e: unknown) => console.error("[memory] embed failed:", e instanceof Error ? e.message : e));
  };
  const seedStart = setTimeout(runSeed, 0);
  const seedTimer = setInterval(runSeed, 15 * 60_000);
  const embedTimer = setInterval(runEmbed, 4_000);
  seedStart.unref();
  seedTimer.unref();
  embedTimer.unref();
  // kick a first embed shortly after seed
  const firstEmbed = setTimeout(runEmbed, 1500);
  firstEmbed.unref();
  return {
    close: () => {
      stopped = true;
      clearTimeout(seedStart);
      clearTimeout(firstEmbed);
      clearInterval(seedTimer);
      clearInterval(embedTimer);
    },
  };
}
