import type { DatabaseSync } from "node:sqlite";
import type { AgentKind, SessionScope } from "../src/shared/agents.ts";
import type { AgentSession, SessionDetail, SessionTurn } from "../src/shared/sessions.ts";
import { HttpError, newId } from "./db.ts";

const SESSIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS agent_sessions (
  id TEXT PRIMARY KEY,
  handle TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('agent','thread')),
  scope_key TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  external_session_id TEXT,
  summary TEXT NOT NULL DEFAULT '',
  turns INTEGER NOT NULL DEFAULT 0,
  last_post_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(handle, scope, scope_key)
);
CREATE INDEX IF NOT EXISTS agent_sessions_handle ON agent_sessions(handle, updated_at DESC);
CREATE TABLE IF NOT EXISTS agent_session_turns (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
  post_id TEXT,
  role TEXT NOT NULL CHECK (role IN ('user','assistant','system')),
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_session_turns_session ON agent_session_turns(session_id, id DESC);
`;

type Row = Record<string, string | number | bigint | null>;

function rowSession(r: Row): AgentSession {
  return {
    id: String(r.id),
    handle: String(r.handle),
    scope: r.scope as SessionScope,
    scopeKey: String(r.scope_key),
    provider: r.provider as AgentKind,
    model: String(r.model ?? ""),
    externalSessionId: (r.external_session_id as string | null) ?? null,
    summary: String(r.summary ?? ""),
    turns: Number(r.turns ?? 0),
    lastPostId: (r.last_post_id as string | null) ?? null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function rowTurn(r: Row): SessionTurn {
  return {
    id: String(r.id),
    sessionId: String(r.session_id),
    postId: (r.post_id as string | null) ?? null,
    role: r.role as SessionTurn["role"],
    content: String(r.content),
    createdAt: String(r.created_at),
  };
}

export class SessionStore {
  readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(SESSIONS_SCHEMA);
  }

  get(id: string): AgentSession | null {
    const r = this.db.prepare("SELECT * FROM agent_sessions WHERE id = ?").get(id) as Row | undefined;
    return r ? rowSession(r) : null;
  }

  detail(id: string, turnLimit = 20): SessionDetail | null {
    const session = this.get(id);
    if (!session) return null;
    const rows = this.db
      .prepare("SELECT * FROM agent_session_turns WHERE session_id = ? ORDER BY id DESC LIMIT ?")
      .all(id, Math.max(1, Math.min(100, turnLimit))) as Row[];
    return { session, turns: rows.reverse().map(rowTurn) };
  }

  list(opts: { handle?: string; scope?: SessionScope; limit?: number } = {}): AgentSession[] {
    const conds: string[] = [];
    const args: Array<string | number> = [];
    if (opts.handle) {
      conds.push("handle = ?");
      args.push(opts.handle.toLowerCase());
    }
    if (opts.scope) {
      conds.push("scope = ?");
      args.push(opts.scope);
    }
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    const lim = Math.max(1, Math.min(200, opts.limit ?? 100));
    const rows = this.db
      .prepare(`SELECT * FROM agent_sessions ${where} ORDER BY updated_at DESC LIMIT ?`)
      .all(...args, lim) as Row[];
    return rows.map(rowSession);
  }

  /** Get or create a persistent session for (handle, scope, scopeKey). Provider/model changes clear external_session_id so the new CLI doesn't try to resume a foreign ID. */
  resolve(input: {
    handle: string;
    scope: SessionScope;
    scopeKey: string;
    provider: AgentKind;
    model: string;
    turnLimit?: number;
  }): SessionDetail {
    const handle = input.handle.trim().toLowerCase();
    const scopeKey = input.scope === "agent" && !input.scopeKey.startsWith("project:") ? "main" : input.scopeKey.trim();
    if (!handle) throw new HttpError(400, "handle is required");
    if (!scopeKey) throw new HttpError(400, "scopeKey is required");
    const existing = this.db
      .prepare("SELECT * FROM agent_sessions WHERE handle = ? AND scope = ? AND scope_key = ?")
      .get(handle, input.scope, scopeKey) as Row | undefined;
    const now = new Date().toISOString();
    if (existing) {
      const id = String(existing.id);
      const changedProvider = String(existing.provider) !== input.provider;
      const changedModel = String(existing.model ?? "") !== input.model;
      if (changedProvider || changedModel) {
        this.db
          .prepare(
            "UPDATE agent_sessions SET provider = ?, model = ?, external_session_id = ?, updated_at = ? WHERE id = ?",
          )
          .run(input.provider, input.model, changedProvider ? null : existing.external_session_id, now, id);
      }
      return this.detail(id, input.turnLimit ?? 16)!;
    }
    const id = newId();
    this.db
      .prepare(
        `INSERT INTO agent_sessions (id, handle, scope, scope_key, provider, model, external_session_id, summary, turns, last_post_id, created_at, updated_at)
         VALUES (?,?,?,?,?,?,NULL,'',0,NULL,?,?)`,
      )
      .run(id, handle, input.scope, scopeKey, input.provider, input.model, now, now);
    return this.detail(id, input.turnLimit ?? 16)!;
  }

  update(
    id: string,
    patch: {
      externalSessionId?: string | null;
      summary?: string;
      lastPostId?: string | null;
      provider?: AgentKind;
      model?: string;
      turns?: ReadonlyArray<{ role: "user" | "assistant" | "system"; content: string; postId?: string | null }>;
    },
  ): SessionDetail {
    const current = this.get(id);
    if (!current) throw new HttpError(404, "session not found");
    const now = new Date().toISOString();
    const sets: string[] = ["updated_at = ?"];
    const vals: Array<string | number | null> = [now];
    if (patch.externalSessionId !== undefined) {
      sets.push("external_session_id = ?");
      vals.push(patch.externalSessionId);
    }
    if (patch.summary !== undefined) {
      sets.push("summary = ?");
      vals.push(patch.summary.slice(0, 8000));
    }
    if (patch.lastPostId !== undefined) {
      sets.push("last_post_id = ?");
      vals.push(patch.lastPostId);
    }
    if (patch.provider !== undefined) {
      sets.push("provider = ?");
      vals.push(patch.provider);
    }
    if (patch.model !== undefined) {
      sets.push("model = ?");
      vals.push(patch.model);
    }
    const addedTurns = patch.turns ?? [];
    if (addedTurns.length) {
      sets.push("turns = turns + ?");
      vals.push(addedTurns.length);
    }
    this.db.exec("BEGIN");
    try {
      this.db.prepare(`UPDATE agent_sessions SET ${sets.join(", ")} WHERE id = ?`).run(...vals, id);
      const insertTurn = this.db.prepare(
        "INSERT INTO agent_session_turns (id, session_id, post_id, role, content, created_at) VALUES (?,?,?,?,?,?)",
      );
      for (const t of addedTurns) {
        insertTurn.run(newId(), id, t.postId ?? null, t.role, t.content.slice(0, 16_000), now);
      }
      // Keep the most recent 60 turns per session so SQLite stays lean.
      if (addedTurns.length) {
        this.db
          .prepare(
            `DELETE FROM agent_session_turns WHERE session_id = ? AND id NOT IN (
               SELECT id FROM agent_session_turns WHERE session_id = ? ORDER BY id DESC LIMIT 60
             )`,
          )
          .run(id, id);
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return this.detail(id)!;
  }

  reset(id: string): AgentSession {
    const current = this.get(id);
    if (!current) throw new HttpError(404, "session not found");
    const now = new Date().toISOString();
    this.db.exec("BEGIN");
    try {
      this.db.prepare("DELETE FROM agent_session_turns WHERE session_id = ?").run(id);
      this.db
        .prepare("UPDATE agent_sessions SET external_session_id = NULL, summary = '', turns = 0, updated_at = ? WHERE id = ?")
        .run(now, id);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return this.get(id)!;
  }

  /** Reset all sessions for a handle (handy for `feed session reset @handle`). */
  resetHandle(handle: string): number {
    const list = this.list({ handle });
    for (const s of list) this.reset(s.id);
    return list.length;
  }

  /** Aggregate turns and latest activity per agent handle for the roster. */
  statsByHandle(): Map<string, { turns: number; lastSessionAt: string | null }> {
    const rows = this.db
      .prepare("SELECT handle, SUM(turns) AS total_turns, MAX(updated_at) AS last_at FROM agent_sessions GROUP BY handle")
      .all() as Row[];
    const map = new Map<string, { turns: number; lastSessionAt: string | null }>();
    for (const r of rows) {
      map.set(String(r.handle), {
        turns: Number(r.total_turns ?? 0),
        lastSessionAt: (r.last_at as string | null) ?? null,
      });
    }
    return map;
  }
}
