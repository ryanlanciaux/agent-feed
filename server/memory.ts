import type { DatabaseSync } from "node:sqlite";
import { newId } from "./db.ts";
import { cosine, decodeVector, encodeVector, EMBED_DIM, EMBED_MODEL, type EmbedFn } from "./embed.ts";
import { scanProjects, toCatalog, type ScannedProject } from "./seed.ts";
import type { AgentsConfig } from "../src/shared/agents.ts";
import { USER_HANDLE, USER_NAME } from "../src/shared/api.ts";
import {
  ENTITY_TYPES,
  RELS,
  ftsQuery,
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
CREATE TABLE IF NOT EXISTS embeddings (
  target_kind TEXT NOT NULL CHECK (target_kind IN ('post','entity')),
  target_id TEXT NOT NULL,
  model TEXT NOT NULL,
  dim INTEGER NOT NULL,
  vector BLOB NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (target_kind, target_id)
);
CREATE VIRTUAL TABLE IF NOT EXISTS posts_fts USING fts5(id UNINDEXED, body, tokenize='porter unicode61');
CREATE VIRTUAL TABLE IF NOT EXISTS entities_fts USING fts5(id UNINDEXED, name, summary, tokenize='porter unicode61');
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
  constructor(db: DatabaseSync) {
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
      this.syncEntityFts(input.id, input.name, input.summary);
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
      data: { source: "remember" },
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
    const model = EMBED_MODEL;
    const posts = this.db
      .prepare(
        `SELECT p.id, p.body AS text FROM posts p
         LEFT JOIN embeddings e ON e.target_kind = 'post' AND e.target_id = p.id AND e.model = ?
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
               LEFT JOIN embeddings e ON e.target_kind = 'entity' AND e.target_id = x.id AND e.model = ?
               WHERE e.target_id IS NULL ORDER BY x.updated_at DESC LIMIT ?`,
            )
            .all(model, room) as Row[]);
    return [
      ...posts.map((r) => ({ kind: "post" as const, id: String(r.id), text: String(r.text ?? "") })),
      ...ents.map((r) => ({ kind: "entity" as const, id: String(r.id), text: String(r.text ?? "") })),
    ];
  }

  putEmbedding(kind: "post" | "entity", id: string, vector: Float32Array): void {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO embeddings (target_kind, target_id, model, dim, vector, updated_at) VALUES (?,?,?,?,?,?)",
      )
      .run(kind, id, EMBED_MODEL, vector.length || EMBED_DIM, encodeVector(vector), nowIso());
  }

  embedPending(embed: EmbedFn, limit = 8): Promise<number> {
    const pending = this.pendingEmbeddings(limit);
    if (!pending.length) return Promise.resolve(0);
    return embed(pending.map((p) => p.text)).then((vecs) => {
      for (let i = 0; i < pending.length; i++) {
        const item = pending[i]!;
        const v = vecs[i];
        if (v) this.putEmbedding(item.kind, item.id, v);
      }
      return pending.length;
    });
  }

  recall(query: string, n = 8, embed?: EmbedFn): RecallHit[] {
    const limit = Math.max(1, Math.min(30, n));
    const byId = new Map<string, RecallHit>();
    const bump = (hit: RecallHit, weight: number) => {
      const key = `${hit.kind}:${hit.id}`;
      const prev = byId.get(key);
      if (!prev) byId.set(key, { ...hit, score: hit.score * weight });
      else byId.set(key, { ...prev, score: prev.score + hit.score * weight, snippet: prev.snippet || hit.snippet });
    };

    const match = ftsQuery(query);
    if (match) {
      const postHits = this.safeFts(
        `SELECT id, bm25(posts_fts) AS rank, snippet(posts_fts, 1, '', '', '…', 16) AS snip FROM posts_fts WHERE posts_fts MATCH ? ORDER BY rank LIMIT ?`,
        match,
        limit * 2,
      );
      postHits.forEach((h, i) => bump({ kind: "post", id: h.id, score: 1 / (60 + i), snippet: h.snip }, 1));
      const entHits = this.safeFts(
        `SELECT id, bm25(entities_fts) AS rank, snippet(entities_fts, 0, '', '', '…', 8) || ' ' || snippet(entities_fts, 1, '', '', '…', 12) AS snip FROM entities_fts WHERE entities_fts MATCH ? ORDER BY rank LIMIT ?`,
        match,
        limit * 2,
      );
      entHits.forEach((h, i) => bump({ kind: "entity", id: h.id, score: 1 / (60 + i), snippet: h.snip.trim() }, 1));
    }

    const qvec = embed ? undefined : null;
    void qvec;
    // Semantic scores are filled by recallSemantic when an embed fn is provided (sync path uses stub).
    return this.finalizeRecall(query, byId, limit, embed);
  }

  private finalizeRecall(query: string, byId: Map<string, RecallHit>, limit: number, embed?: EmbedFn): RecallHit[] {
    const finish = (map: Map<string, RecallHit>): RecallHit[] => {
      const hits = [...map.values()].map((h) => this.decorate(h)).sort((a, b) => b.score - a.score);
      return hits.slice(0, limit);
    };
    if (!embed) return finish(byId);
    const text = query.replace(/\s+/g, " ").slice(0, 2000);
    // embed is async; callers that need semantic should use recallAsync.
    void text;
    return finish(byId);
  }

  async recallAsync(query: string, n = 8, embed: EmbedFn): Promise<RecallHit[]> {
    const limit = Math.max(1, Math.min(30, n));
    const lexical = this.recall(query, limit * 2);
    const byId = new Map(lexical.map((h) => [`${h.kind}:${h.id}`, { ...h }]));
    try {
      const [qvec] = await embed([query]);
      if (qvec) this.addSemantic(byId, qvec, limit);
    } catch (e) {
      console.error("[memory] embed recall failed:", e instanceof Error ? e.message : e);
    }
    return [...byId.values()].map((h) => this.decorate(h)).sort((a, b) => b.score - a.score).slice(0, limit);
  }

  /** Sync recall that also applies stub or provided embeddings. For tests. */
  recallHybrid(query: string, n: number, embedSync: (texts: ReadonlyArray<string>) => Float32Array[]): RecallHit[] {
    const limit = Math.max(1, Math.min(30, n));
    const lexical = this.recall(query, limit * 2);
    const byId = new Map(lexical.map((h) => [`${h.kind}:${h.id}`, { ...h }]));
    const [qvec] = embedSync([query]);
    if (qvec) this.addSemantic(byId, qvec, limit);
    return [...byId.values()].map((h) => this.decorate(h)).sort((a, b) => b.score - a.score).slice(0, limit);
  }

  private addSemantic(byId: Map<string, RecallHit>, qvec: Float32Array, limit: number): void {
    const rows = this.db
      .prepare("SELECT target_kind, target_id, vector FROM embeddings WHERE model = ?")
      .all(EMBED_MODEL) as Row[];
    const scored: Array<{ kind: "post" | "entity"; id: string; score: number }> = [];
    for (const r of rows) {
      const raw = r.vector;
      if (!raw) continue;
      const vec = decodeVector(raw as Buffer);
      const score = cosine(qvec, vec);
      if (score < 0.15) continue;
      scored.push({ kind: r.target_kind as "post" | "entity", id: String(r.target_id), score });
    }
    scored.sort((a, b) => b.score - a.score);
    scored.slice(0, limit * 3).forEach((s, i) => {
      const key = `${s.kind}:${s.id}`;
      const rrf = 1 / (60 + i);
      const prev = byId.get(key);
      if (!prev) byId.set(key, { kind: s.kind, id: s.id, score: rrf + s.score * 0.2, snippet: "" });
      else byId.set(key, { ...prev, score: prev.score + rrf + s.score * 0.2 });
    });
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
    return {
      entities: n("SELECT COUNT(*) AS c FROM entities"),
      links: n("SELECT COUNT(*) AS c FROM links"),
      embeddings: n("SELECT COUNT(*) AS c FROM embeddings"),
      pending: this.pendingEmbeddings(1000).length,
    };
  }
}
