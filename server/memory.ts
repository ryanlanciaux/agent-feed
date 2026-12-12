import type { DatabaseSync } from "node:sqlite";
import { newId } from "./db.ts";
import { Intelligence } from "./intelligence.ts";
import { cosine, decodeVector, encodeVector, type EmbedFn } from "./embed.ts";
import { scanProjects, toCatalog, type ScannedProject } from "./seed.ts";
import type { AgentsConfig } from "../src/shared/agents.ts";
import { USER_HANDLE, USER_NAME } from "../src/shared/api.ts";
import type { AgentNote } from "../src/shared/sessions.ts";
import {
  ENTITY_TYPES,
  RELS,
  ftsQuery, matchProject,
  type Entity,
  type EntityType,
  type EntityView,
  type LinkedRef,
  type ProjectCatalogEntry,
  type RecallHit,
  type Rel,
  type RememberRequest,
} from "../src/shared/ontology.ts";

const MEMORY_SCHEMA = `
CREATE TABLE IF NOT EXISTS entities (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('project','agent','person','decision','fact','topic')),
  name TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS entities_type ON entities(type);
CREATE INDEX IF NOT EXISTS entities_name ON entities(name COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS links (
  src TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  rel TEXT NOT NULL CHECK (rel IN ('about','part_of','decided_in','works_on','mentions')),
  dst TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  PRIMARY KEY (src, rel, dst)
);
CREATE TABLE IF NOT EXISTS memory_vectors (
  target_kind TEXT NOT NULL CHECK (target_kind IN ('post','entity')),
  target_id TEXT NOT NULL,
  model TEXT NOT NULL,
  dim INTEGER NOT NULL,
  vector BLOB NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (model, target_kind, target_id)
);
CREATE INDEX IF NOT EXISTS vector_targets ON memory_vectors(target_kind,target_id);
CREATE TABLE IF NOT EXISTS annotations (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  capability TEXT NOT NULL,
  model TEXT NOT NULL,
  content TEXT NOT NULL,
  PRIMARY KEY(post_id,capability)
);
CREATE VIRTUAL TABLE IF NOT EXISTS annotations_fts USING fts5(id UNINDEXED, body, tokenize='porter unicode61');
CREATE TRIGGER IF NOT EXISTS annotation_insert AFTER INSERT ON annotations BEGIN
  DELETE FROM annotations_fts WHERE id=new.post_id;
  INSERT INTO annotations_fts SELECT post_id,group_concat(content,' ') FROM annotations WHERE post_id=new.post_id GROUP BY post_id;
END;
CREATE TRIGGER IF NOT EXISTS annotation_delete AFTER DELETE ON annotations BEGIN
  DELETE FROM annotations_fts WHERE id=old.post_id;
  INSERT INTO annotations_fts SELECT post_id,group_concat(content,' ') FROM annotations WHERE post_id=old.post_id GROUP BY post_id;
END;
CREATE VIRTUAL TABLE IF NOT EXISTS posts_fts USING fts5(id UNINDEXED, body, tokenize='porter unicode61');
CREATE VIRTUAL TABLE IF NOT EXISTS entities_fts USING fts5(id UNINDEXED, name, summary, tokenize='porter unicode61');
CREATE TABLE IF NOT EXISTS agent_notes (
  handle TEXT PRIMARY KEY,
  notes TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
`;

function nowIso(): string {
  return new Date().toISOString();
}

type Row = Record<string, string | number | bigint | null | Buffer | Uint8Array>;

function rowEntity(r: Row): Entity {
  let data: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(String(r.data ?? "{}")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
  } catch {
    data = {};
  }
  return {
    id: String(r.id),
    type: r.type as EntityType,
    name: String(r.name),
    summary: String(r.summary ?? ""),
    data,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

export class Memory {
  readonly db: DatabaseSync;
  readonly engine: Intelligence;
  indexError = "";
  backgroundError = "";
  constructor(db: DatabaseSync, engine = new Intelligence()) {
    this.engine = engine;
    this.db = db;
    this.db.exec(MEMORY_SCHEMA);
    this.backfillFts();
  }

  private backfillFts(): void {
    const posts = (this.db.prepare("SELECT COUNT(*) AS c FROM posts_fts").get() as Row).c;
    if (Number(posts) === 0) {
      this.db.exec("INSERT INTO posts_fts(id, body) SELECT id, body FROM posts");
    }
    const ents = (this.db.prepare("SELECT COUNT(*) AS c FROM entities_fts").get() as Row).c;
    if (Number(ents) === 0) {
      this.db.exec("INSERT INTO entities_fts(id, name, summary) SELECT id, name, summary FROM entities");
    }
  }

  upsertEntity(input: {
    id: string;
    type: EntityType;
    name: string;
    summary: string;
    data?: Record<string, unknown>;
  }): Entity {
    if (!ENTITY_TYPES.includes(input.type)) throw new Error(`unknown entity type ${input.type}`);
    const existing = this.entity(input.id);
    const now = nowIso();
    const data = JSON.stringify(input.data ?? existing?.data ?? {});
    if (existing) {
      this.db
        .prepare("UPDATE entities SET type=?, name=?, summary=?, data=?, updated_at=? WHERE id=?")
        .run(input.type, input.name, input.summary, data, now, input.id);
      if (existing.name !== input.name || existing.summary !== input.summary) {
        this.syncEntityFts(input.id, input.name, input.summary);
        this.db.prepare("DELETE FROM memory_vectors WHERE target_kind='entity' AND target_id=?").run(input.id);
      }
    } else {
      this.db
        .prepare("INSERT INTO entities (id, type, name, summary, data, created_at, updated_at) VALUES (?,?,?,?,?,?,?)")
        .run(input.id, input.type, input.name, input.summary, data, now, now);
      this.db.prepare("INSERT INTO entities_fts(id, name, summary) VALUES (?,?,?)").run(input.id, input.name, input.summary);
    }
    return this.entity(input.id)!;
  }

  private syncEntityFts(id: string, name: string, summary: string): void {
    this.db.prepare("DELETE FROM entities_fts WHERE id = ?").run(id);
    this.db.prepare("INSERT INTO entities_fts(id, name, summary) VALUES (?,?,?)").run(id, name, summary);
  }

  indexPost(id: string, body: string): void {
    this.db.prepare("DELETE FROM posts_fts WHERE id = ?").run(id);
    this.db.prepare("INSERT INTO posts_fts(id, body) VALUES (?,?)").run(id, body);
  }

  getNote(handle: string): AgentNote {
    const h = handle.trim().replace(/^@/, "").toLowerCase();
    const r = this.db.prepare("SELECT handle, notes, updated_at FROM agent_notes WHERE handle = ?").get(h) as Row | undefined;
    if (!r) return { handle: h, notes: "", updatedAt: "" };
    return { handle: String(r.handle), notes: String(r.notes ?? ""), updatedAt: String(r.updated_at ?? "") };
  }

  listNotes(): AgentNote[] {
    const rows = this.db.prepare("SELECT handle, notes, updated_at FROM agent_notes ORDER BY updated_at DESC").all() as Row[];
    return rows.map((r) => ({ handle: String(r.handle), notes: String(r.notes ?? ""), updatedAt: String(r.updated_at ?? "") }));
  }

  setNote(handle: string, notes: string): AgentNote {
    const h = handle.trim().replace(/^@/, "").toLowerCase();
    const trimmed = notes.trim().slice(0, 8000);
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO agent_notes (handle, notes, updated_at) VALUES (?,?,?)
         ON CONFLICT(handle) DO UPDATE SET notes=excluded.notes, updated_at=excluded.updated_at`,
      )
      .run(h, trimmed, now);
    return { handle: h, notes: trimmed, updatedAt: now };
  }

  appendNote(handle: string, line: string): AgentNote {
    const cur = this.getNote(handle);
    const addition = line.trim();
    if (!addition) return cur;
    const existingLines = cur.notes ? cur.notes.split("\n") : [];
    if (existingLines.some((l) => l.trim().toLowerCase() === addition.toLowerCase())) return cur;
    const merged = [...existingLines, addition].join("\n").slice(-8000);
    return this.setNote(handle, merged);
  }

  entity(id: string): Entity | null {
    const r = this.db.prepare("SELECT * FROM entities WHERE id = ?").get(id) as Row | undefined;
    return r ? rowEntity(r) : null;
  }

  findByName(name: string, type?: EntityType): Entity | null {
    const exact = type
      ? (this.db.prepare("SELECT * FROM entities WHERE name = ? COLLATE NOCASE AND type = ? LIMIT 1").get(name, type) as Row | undefined)
      : (this.db.prepare("SELECT * FROM entities WHERE name = ? COLLATE NOCASE LIMIT 1").get(name) as Row | undefined);
    if (exact) return rowEntity(exact);
    if (name.includes(":")) return this.entity(name);
    return null;
  }

  resolveEntityRef(ref: string): Entity | null {
    return this.entity(ref) ?? this.findByName(ref);
  }

  view(id: string): EntityView | null {
    const entity = this.entity(id) ?? this.findByName(id);
    if (!entity) return null;
    const out = this.db.prepare("SELECT rel, dst FROM links WHERE src = ?").all(entity.id) as Row[];
    const inn = this.db.prepare("SELECT rel, src FROM links WHERE dst = ?").all(entity.id) as Row[];
    const links: LinkedRef[] = [];
    for (const r of out) {
      const other = this.entity(String(r.dst));
      if (other) links.push({ rel: r.rel as Rel, direction: "out", entity: other });
    }
    for (const r of inn) {
      const other = this.entity(String(r.src));
      if (other) links.push({ rel: r.rel as Rel, direction: "in", entity: other });
    }
    return { ...entity, links };
  }

  list(type?: EntityType): EntityView[] {
    const rows = (
      type
        ? this.db.prepare("SELECT * FROM entities WHERE type = ? ORDER BY type, name COLLATE NOCASE").all(type)
        : this.db.prepare("SELECT * FROM entities ORDER BY type, name COLLATE NOCASE").all()
    ) as Row[];
    return rows.map((r) => this.view(String(r.id))!).filter(Boolean);
  }

  addLink(src: string, rel: Rel, dst: string): void {
    if (!RELS.includes(rel)) throw new Error(`unknown rel ${rel}`);
    if (!this.entity(src)) throw new Error(`unknown entity ${src}`);
    if (!this.entity(dst)) throw new Error(`unknown entity ${dst}`);
    this.db.prepare("INSERT OR IGNORE INTO links (src, rel, dst) VALUES (?,?,?)").run(src, rel, dst);
  }

  remember(req: RememberRequest, id?: string): EntityView {
    const entityId = id ?? `${req.type}:${newId()}`;
    const entity = this.upsertEntity({
      id: entityId,
      type: req.type,
      name: req.name.trim(),
      summary: req.summary.trim(),
      data: { source: "remember", ...(req.sourcePostId ? { sourcePostId: req.sourcePostId } : {}) },
    });
    for (const link of req.links ?? []) {
      const other = this.resolveEntityRef(link.entity);
      if (!other) throw new Error(`link target not found: ${link.entity}`);
      this.addLink(entity.id, link.rel, other.id);
    }
    return this.view(entity.id)!;
  }

  seedProjects(projects: ReadonlyArray<ScannedProject> = scanProjects()): ProjectCatalogEntry[] {
    for (const p of projects) {
      this.upsertEntity({
        id: `project:${p.name}`,
        type: "project",
        name: p.name,
        summary: p.summary,
        data: { path: p.path, lastCommit: p.lastCommit, aliases: p.aliases },
      });
    }
    return toCatalog(projects);
  }

  seedAgents(config: AgentsConfig): void {
    this.upsertEntity({
      id: `person:${USER_HANDLE}`,
      type: "person",
      name: USER_NAME,
      summary: `Owner of this machine and the agent-feed user (@${USER_HANDLE}).`,
      data: { handle: USER_HANDLE },
    });
    this.upsertEntity({
      id: "agent:dispatcher",
      type: "agent",
      name: "Dispatcher",
      summary: "Opus dispatcher. Replies to posts and routes work to configured agents.",
      data: { handle: "dispatcher", kind: "claude", model: "opus" },
    });
    this.upsertEntity({
      id: "agent:scout",
      type: "agent",
      name: "Scout",
      summary: "Proactive digests of recent work across ~/projects.",
      data: { handle: "scout" },
    });
    for (const a of config.agents) {
      this.upsertEntity({
        id: `agent:${a.handle}`,
        type: "agent",
        name: a.name,
        summary: a.role.replace(/\s+/g, " ").slice(0, 240),
        data: { handle: a.handle, kind: a.kind, model: a.model, cwd: a.cwd, enabled: a.enabled },
      });
    }
  }

  catalog(): ProjectCatalogEntry[] {
    const rows = this.db.prepare("SELECT * FROM entities WHERE type = 'project' ORDER BY name COLLATE NOCASE").all() as Row[];
    return rows.map((r) => {
      const e = rowEntity(r);
      const path = typeof e.data.path === "string" ? e.data.path : "";
      const lastCommit = typeof e.data.lastCommit === "string" ? e.data.lastCommit : undefined;
      const aliases = Array.isArray(e.data.aliases) ? e.data.aliases.map(String) : [];
      return { id: e.id, name: e.name, path, summary: e.summary, ...(lastCommit ? { lastCommit } : {}), aliases };
    });
  }

  pendingEmbeddings(limit = 8): Array<{ kind: "post" | "entity"; id: string; text: string }> {
    const model = this.indexKey;
    if (model === "off") return [];
    const posts = this.db
      .prepare(
        `SELECT p.id, p.body AS text FROM posts p
         LEFT JOIN memory_vectors e ON e.target_kind = 'post' AND e.target_id = p.id AND e.model = ?
         WHERE e.target_id IS NULL ORDER BY p.id DESC LIMIT ?`,
      )
      .all(model, limit) as Row[];
    const room = Math.max(0, limit - posts.length);
    const ents =
      room === 0
        ? []
        : (this.db
            .prepare(
              `SELECT x.id, (x.name || ' ' || x.summary) AS text FROM entities x
               LEFT JOIN memory_vectors e ON e.target_kind = 'entity' AND e.target_id = x.id AND e.model = ?
               WHERE e.target_id IS NULL ORDER BY x.updated_at DESC LIMIT ?`,
            )
            .all(model, room) as Row[]);
    return [
      ...posts.map((r) => ({ kind: "post" as const, id: String(r.id), text: String(r.text ?? "") })),
      ...ents.map((r) => ({ kind: "entity" as const, id: String(r.id), text: String(r.text ?? "") })),
    ];
  }

  get indexKey() { return this.engine.version("embeddings"); }

  indexStatus() {
    const row = this.db.prepare("SELECT count(*) AS n, max(dim) AS dim FROM memory_vectors WHERE model=?").get(this.indexKey)!;
    const total = Number(this.db.prepare("SELECT (SELECT count(*) FROM posts)+(SELECT count(*) FROM entities) AS n").get()!.n);
    const indexed = Number(row.n);
    return { dimensions: Number(row.dim ?? 0), indexed, pending: this.indexKey === "off" ? 0 : Math.max(0, total - indexed), error: this.indexError };
  }

  putEmbedding(kind: "post" | "entity", id: string, vector: Float32Array): void {
    this.db.prepare("INSERT OR REPLACE INTO memory_vectors (target_kind,target_id,model,dim,vector,updated_at) VALUES (?,?,?,?,?,?)")
      .run(kind, id, this.indexKey, vector.length, encodeVector(vector), nowIso());
  }

  async embedPending(embed: EmbedFn, limit = 8): Promise<number> {
    const version = this.indexKey;
    const pending = this.pendingEmbeddings(limit);
    if (!pending.length) return 0;
    const vectors = await embed(pending.map(p => p.text));
    if (version !== this.indexKey || !this.db.isOpen) return 0;
    const dim = vectors[0]?.length;
    if (!dim || vectors.length !== pending.length || vectors.some(v => v.length !== dim || !v.every(Number.isFinite))) {
      throw new Error("Invalid embedding batch");
    }
    this.db.exec("BEGIN");
    try {
      // A model tag may have been repointed to different weights.
      this.db.prepare("DELETE FROM memory_vectors WHERE model=? AND dim<>?").run(version, dim);
      for (const [i, item] of pending.entries()) {
        if (item.kind === "entity") {
          const current = this.entity(item.id);
          if (!current || current.name + " " + current.summary !== item.text) continue;
        }
        this.putEmbedding(item.kind, item.id, vectors[i]!);
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    this.indexError = "";
    return pending.length;
  }

  recall(query: string, n = 8): RecallHit[] {
    return this.rank(query, n);
  }

  async recallAsync(query: string, n: number, embed: EmbedFn): Promise<RecallHit[]> {
    const key = this.indexKey;
    if (key === "off" || !this.engine.preferences.retrieval.semantic) return this.rank(query, n);
    let vector: Float32Array | undefined;
    try {
      [vector] = await embed([query]);
    } catch {
      // Search remains usable during outages and model downloads.
      this.indexError = "Semantic search unavailable. Using keyword search.";
    }
    return this.rank(query, n, key === this.indexKey ? vector : undefined);
  }

  recallHybrid(query: string, n: number, embedSync: (texts: ReadonlyArray<string>) => Float32Array[]): RecallHit[] {
    return this.rank(query, n, embedSync([query])[0]);
  }

  private rank(query: string, n: number, vector?: Float32Array) {
    const limit = Number.isFinite(n) ? Math.max(1, Math.min(30, Math.floor(n))) : 8;
    const w = this.engine.preferences.retrieval;
    const byId = new Map<string, RecallHit>();
    const bump = (kind: RecallHit["kind"], id: string, score: number, snippet = "") => {
      if (!(score > 0)) return;
      const key = kind + ":" + id;
      const old = byId.get(key);
      byId.set(key, { kind, id, score: score + (old?.score ?? 0), snippet: old?.snippet || snippet });
    };
    const hasVectors = vector?.length && this.db.prepare("SELECT 1 FROM memory_vectors WHERE model=? AND dim=? LIMIT 1")
      .get(this.indexKey, vector.length);
    if (vector && hasVectors && w.semantic) {
      const rows = this.db.prepare("SELECT target_kind,target_id,vector FROM memory_vectors WHERE model=? AND dim=?").iterate(this.indexKey, vector.length);
      const scored = [];
      for (const row of rows) {
        const score = cosine(vector, decodeVector(row.vector as Buffer));
        if (score >= 0.15) scored.push({ kind: row.target_kind as RecallHit["kind"], id: String(row.target_id), score });
      }
      scored.sort((a,b) => b.score - a.score).slice(0, limit * 3).forEach(s => bump(s.kind, s.id, w.semantic * s.score));
    }
    const match = ftsQuery(query);
    const lexical = w.keyword || (!hasVectors ? 1 : 0);
    if (match && lexical) {
      const posts = this.safeFts("SELECT id, snippet(posts_fts,1,'','','…',16) AS snip FROM posts_fts WHERE posts_fts MATCH ? ORDER BY rank LIMIT ?", match, limit * 2);
      const entities = this.safeFts("SELECT id, snippet(entities_fts,-1,'','','…',16) AS snip FROM entities_fts WHERE entities_fts MATCH ? ORDER BY rank LIMIT ?", match, limit * 2);
      posts.forEach((h,i) => bump("post", h.id, lexical / (1 + i / 8), h.snip));
      entities.forEach((h,i) => bump("entity", h.id, lexical / (1 + i / 8), h.snip));
      for (const h of this.safeFts("SELECT id, '' AS snip FROM annotations_fts WHERE annotations_fts MATCH ? ORDER BY rank LIMIT ?", match, limit)) {
        bump("post", h.id, lexical * 0.75);
      }
    }
    const project = matchProject(query, this.catalog());
    if (w.relationships) {
      const related = this.db.prepare("SELECT dst AS id FROM links WHERE src=? UNION SELECT src AS id FROM links WHERE dst=? LIMIT 24");
      // One hop only. A popular project must not recursively flood the results.
      for (const hit of [...byId.values()]) {
        if (hit.kind !== "entity") continue;
        const boost = w.relationships * Math.min(1, hit.score / Math.max(1, lexical, w.semantic));
        for (const row of related.all(hit.id, hit.id)) {
          const id = String(row.id);
          const k = "entity:" + id;
          if (!byId.has(k)) bump("entity", id, boost);
          else if (hit.id === project?.id) bump("entity", id, boost);
        }
      }
    }
    const post = this.db.prepare("SELECT p.created_at, root.body FROM posts p JOIN posts root ON root.id=p.root_id WHERE p.id=?");
    const catalog = project ? [project] : [];
    for (const hit of [...byId.values()]) {
      if (hit.kind !== "entity") continue;
      const source = this.entity(hit.id)?.data.sourcePostId;
      if (typeof source === "string" && w.relationships) bump("post", source, Math.min(hit.score, w.relationships));
    }
    return [...byId.values()].map(hit => {
      const row = hit.kind === "post" ? post.get(hit.id) : undefined;
      const stamp = row?.created_at ?? this.entity(hit.id)?.updatedAt;
      const age = stamp ? Math.max(0, Date.now() - Date.parse(String(stamp))) : Infinity;
      const projectHit = project && (hit.id === project.id || (row && matchProject(String(row.body), catalog)));
      const score = hit.score + w.recency / (1 + age / 2_592_000_000) + (projectHit ? w.projectRelevance : 0);
      return { ...hit, score };
    }).sort((a,b) => b.score - a.score).slice(0, limit).map(h => this.decorate(h));
  }

  private decorate(hit: RecallHit): RecallHit {
    if (hit.kind === "entity") {
      const e = this.entity(hit.id);
      if (!e) return hit;
      return {
        ...hit,
        name: e.name,
        type: e.type,
        snippet: hit.snippet.trim() || e.summary || e.name,
      };
    }
    const r = this.db
      .prepare(
        `SELECT p.body, a.handle FROM posts p JOIN authors a ON a.id = p.author_id WHERE p.id = ?`,
      )
      .get(hit.id) as Row | undefined;
    if (!r) return hit;
    return {
      ...hit,
      authorHandle: String(r.handle),
      snippet: hit.snippet.trim() || String(r.body ?? "").replace(/\s+/g, " ").slice(0, 180),
    };
  }

  private safeFts(sql: string, match: string, limit: number): Array<{ id: string; snip: string }> {
    try {
      const rows = this.db.prepare(sql).all(match, limit) as Row[];
      return rows.map((r) => ({ id: String(r.id), snip: String(r.snip ?? "") }));
    } catch {
      return [];
    }
  }

  counts(): { entities: number; links: number; embeddings: number; pending: number } {
    const n = (sql: string) => Number((this.db.prepare(sql).get() as Row).c);
    const index = this.indexStatus();
    return {
      entities: n("SELECT COUNT(*) AS c FROM entities"),
      links: n("SELECT COUNT(*) AS c FROM links"),
      embeddings: index.indexed,
      pending: index.pending,
    };
  }
}
