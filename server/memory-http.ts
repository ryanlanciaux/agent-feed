import type { IncomingMessage, ServerResponse } from "node:http";
import { loadAgentsConfig } from "../dispatcher/config.ts";
import { HttpError } from "./db.ts";
import { annotate, pendingAnnotations } from "./annotations.ts";
import { capabilities, type Capability, type IntelligenceStatus } from "../src/shared/intelligence.ts";
import { Memory } from "./memory.ts";
import { scanProjects } from "./seed.ts";
import { ENTITY_TYPES, RememberRequest, type EntityType } from "../src/shared/ontology.ts";
import { Schema } from "effect";

export function memoryStatus(memory: Memory): Record<string, unknown> {
  return { model: memory.engine.preferences.intelligence.embeddings.model || "off", skip: process.env.FEED_SKIP_EMBED === "1", ...memory.counts() };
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
  onMutate?: () => void,
): Promise<boolean> {
  if (path === "/api/intelligence" || path === "/api/intelligence/test") {
    const { engine } = memory;
    const status = (notice = ""): IntelligenceStatus => ({
      preferences: engine.preferences, providers: engine.describe(), index: memory.indexStatus(),
      background: { pending: pendingAnnotations(memory), error: memory.backgroundError }, notice,
    });
    if (path.endsWith("/test")) {
      if (method !== "POST") return false;
      const body = await readJson(req);
      const cap = body.capability as Capability;
      const prefs = engine.validate(body.preferences);
      if (!capabilities.includes(cap) || prefs.intelligence[cap].provider === "off")
        throw new HttpError(400, "Choose an enabled capability.");
      let notice = "Provider responded successfully.";
      try {
        if (cap === "embeddings") {
          const [v] = await engine.embeddings(prefs)(["Test document"]);
          if (!v?.length) throw new Error();
          notice = "Embedding test passed with " + v.length + " dimensions.";
        } else {
          const reply = await engine.generate(cap, "Return JSON with ok set to true.", "Test", {
            type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"],
          }, prefs);
          if (JSON.parse(reply).ok !== true) throw new Error();
        }
      } catch {
        throw new HttpError(502, "Test failed. Check the provider, model and server credentials.");
      }
      return send(res, 200, status(notice)), true;
    }
    if (method === "GET") return send(res, 200, status()), true;
    if (method === "PUT") {
      engine.save(await readJson(req));
      memory.indexError = memory.backgroundError = "";
      onMutate?.();
      return send(res, 200, status("Model settings saved.")), true;
    }
  }
  if (path === "/api/memory" && method === "GET") {
    const typeRaw = url.searchParams.get("type");
    const type = typeRaw && ENTITY_TYPES.includes(typeRaw as EntityType) ? (typeRaw as EntityType) : undefined;
    const q = (url.searchParams.get("q") ?? "").trim();
    if (q) {
      const hits = await memory.recallAsync(q, Number(url.searchParams.get("n") ?? 20), memory.engine.embeddings());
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
    const hits = await memory.recallAsync(q, n, memory.engine.embeddings());
    return send(res, 200, { query: q, hits }), true;
  }

  if (path === "/api/memory/notes" && method === "GET") {
    return send(res, 200, { notes: memory.listNotes() }), true;
  }

  const nm = path.match(/^\/api\/memory\/notes\/@?([A-Za-z0-9_-]+)$/);
  if (nm) {
    const handle = nm[1]!.toLowerCase();
    if (method === "GET") {
      return send(res, 200, { note: memory.getNote(handle) }), true;
    }
    if (method === "PUT" || method === "PATCH") {
      const body = await readJson(req);
      let note;
      if (typeof body.append === "string") note = memory.appendNote(handle, body.append);
      else if (typeof body.notes === "string") note = memory.setNote(handle, body.notes);
      else throw new HttpError(400, "notes or append string is required");
      onMutate?.();
      return send(res, 200, { note }), true;
    }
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
    onMutate?.();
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
  let running = false;
  const failures = new Map<string, number>();
  const runEmbed = async () => {
    if (stopped || running) return;
    running = true;
    try {
      for (const cap of ["embeddings", "extraction", "summaries"] as const) {
        if (stopped) return;
        const key = cap + memory.engine.version(cap);
        if ((failures.get(key) ?? 0) > Date.now()) continue;
        try {
          if (cap === "embeddings") await memory.embedPending(memory.engine.embeddings(), 6);
          else await annotate(memory, cap);
          failures.delete(key);
        } catch {
          failures.set(key, Date.now() + 60_000);
          if (cap === "embeddings") memory.indexError = "Indexing paused. Retrying in a minute.";
        }
      }
      memory.backgroundError = (["extraction", "summaries"] as const)
        .some(cap => failures.has(cap + memory.engine.version(cap))) ? "Background processing paused. Retrying in a minute." : "";
    } finally { running = false; }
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
