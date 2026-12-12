import type { DatabaseSync } from "node:sqlite";
import {
  computeNextRunAt,
  validateSchedule,
  type CreateRoutineRequest,
  type Routine,
  type RoutineRun,
  type RoutineScheduleKind,
  type RoutineStatus,
} from "../src/shared/schedule.ts";
import { HttpError, newId } from "./db.ts";

const ROUTINES_SCHEMA = `
CREATE TABLE IF NOT EXISTS routines (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  agent_handle TEXT NOT NULL,
  prompt TEXT NOT NULL,
  schedule_kind TEXT NOT NULL CHECK (schedule_kind IN ('interval','cron','git_push','manual')),
  schedule_expr TEXT NOT NULL DEFAULT '',
  cwd TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  next_run_at TEXT,
  last_status TEXT,
  last_post_id TEXT,
  last_error TEXT,
  last_git_head TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS routines_due ON routines(enabled, next_run_at);
CREATE TABLE IF NOT EXISTS routine_runs (
  id TEXT PRIMARY KEY,
  routine_id TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('ok','error','running')),
  post_id TEXT,
  summary TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS routine_runs_routine ON routine_runs(routine_id, id DESC);
`;

type Row = Record<string, string | number | bigint | null>;

function rowRoutine(r: Row): Routine {
  return {
    id: String(r.id),
    name: String(r.name),
    agentHandle: String(r.agent_handle),
    prompt: String(r.prompt),
    scheduleKind: r.schedule_kind as RoutineScheduleKind,
    scheduleExpr: String(r.schedule_expr ?? ""),
    cwd: (r.cwd as string | null) ?? null,
    enabled: Number(r.enabled) === 1,
    lastRunAt: (r.last_run_at as string | null) ?? null,
    nextRunAt: (r.next_run_at as string | null) ?? null,
    lastStatus: (r.last_status as RoutineStatus | null) ?? null,
    lastPostId: (r.last_post_id as string | null) ?? null,
    lastError: (r.last_error as string | null) ?? null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function rowRun(r: Row): RoutineRun {
  return {
    id: String(r.id),
    routineId: String(r.routine_id),
    status: r.status as RoutineStatus,
    postId: (r.post_id as string | null) ?? null,
    summary: String(r.summary ?? ""),
    startedAt: String(r.started_at),
    finishedAt: (r.finished_at as string | null) ?? null,
  };
}

export interface PatchRoutineInput {
  name?: string;
  agentHandle?: string;
  prompt?: string;
  scheduleKind?: RoutineScheduleKind;
  scheduleExpr?: string;
  cwd?: string | null;
  enabled?: boolean;
}

export class RoutineStore {
  readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(ROUTINES_SCHEMA);
  }

  list(): Routine[] {
    const rows = this.db.prepare("SELECT * FROM routines ORDER BY created_at DESC").all() as Row[];
    return rows.map(rowRoutine);
  }

  get(id: string): Routine | null {
    const r = this.db.prepare("SELECT * FROM routines WHERE id = ?").get(id) as Row | undefined;
    return r ? rowRoutine(r) : null;
  }

  runs(routineId: string, limit = 20): RoutineRun[] {
    const rows = this.db
      .prepare("SELECT * FROM routine_runs WHERE routine_id = ? ORDER BY id DESC LIMIT ?")
      .all(routineId, Math.max(1, Math.min(100, limit))) as Row[];
    return rows.map(rowRun);
  }

  create(input: CreateRoutineRequest, now = new Date()): Routine {
    const scheduleErr = validateSchedule(input.scheduleKind, input.scheduleExpr);
    if (scheduleErr) throw new HttpError(400, scheduleErr);
    const id = newId();
    const iso = now.toISOString();
    const enabled = input.enabled ?? true;
    const nextRunAt = enabled ? computeNextRunAt(input.scheduleKind, input.scheduleExpr, now) : null;
    const handle = input.agentHandle.trim().replace(/^@/, "").toLowerCase();
    const cwd = input.cwd?.trim() || null;
    this.db
      .prepare(
        `INSERT INTO routines (id, name, agent_handle, prompt, schedule_kind, schedule_expr, cwd, enabled, next_run_at, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(id, input.name.trim(), handle, input.prompt.trim(), input.scheduleKind, input.scheduleExpr.trim(), cwd, enabled ? 1 : 0, nextRunAt, iso, iso);
    return this.get(id)!;
  }

  patch(id: string, input: PatchRoutineInput, now = new Date()): Routine {
    const cur = this.get(id);
    if (!cur) throw new HttpError(404, "routine not found");
    const name = input.name !== undefined ? input.name.trim() : cur.name;
    const agentHandle = input.agentHandle !== undefined ? input.agentHandle.trim().replace(/^@/, "").toLowerCase() : cur.agentHandle;
    const prompt = input.prompt !== undefined ? input.prompt.trim() : cur.prompt;
    const scheduleKind = input.scheduleKind ?? cur.scheduleKind;
    const scheduleExpr = input.scheduleExpr !== undefined ? input.scheduleExpr.trim() : cur.scheduleExpr;
    const cwd = input.cwd !== undefined ? (input.cwd?.trim() || null) : cur.cwd;
    const enabled = input.enabled ?? cur.enabled;
    if (!name) throw new HttpError(400, "name is required");
    if (!agentHandle) throw new HttpError(400, "agentHandle is required");
    if (!prompt) throw new HttpError(400, "prompt is required");
    const err = validateSchedule(scheduleKind, scheduleExpr);
    if (err) throw new HttpError(400, err);
    const scheduleChanged = scheduleKind !== cur.scheduleKind || scheduleExpr !== cur.scheduleExpr || (enabled && !cur.enabled);
    const nextRunAt = !enabled ? null : scheduleChanged ? computeNextRunAt(scheduleKind, scheduleExpr, now) : cur.nextRunAt;
    this.db
      .prepare(
        `UPDATE routines SET name=?, agent_handle=?, prompt=?, schedule_kind=?, schedule_expr=?, cwd=?, enabled=?, next_run_at=?, updated_at=? WHERE id=?`,
      )
      .run(name, agentHandle, prompt, scheduleKind, scheduleExpr, cwd, enabled ? 1 : 0, nextRunAt, now.toISOString(), id);
    return this.get(id)!;
  }

  remove(id: string): void {
    const r = this.db.prepare("DELETE FROM routines WHERE id = ?").run(id);
    if (Number(r.changes) === 0) throw new HttpError(404, "routine not found");
  }

  due(now = new Date()): Routine[] {
    const iso = now.toISOString();
    const rows = this.db
      .prepare(
        `SELECT * FROM routines
         WHERE enabled = 1
           AND (last_status IS NULL OR last_status != 'running')
           AND next_run_at IS NOT NULL
           AND next_run_at <= ?
         ORDER BY next_run_at ASC`,
      )
      .all(iso) as Row[];
    return rows.map(rowRoutine);
  }

  gitWatchers(): Array<Routine & { lastGitHead: string | null }> {
    const rows = this.db
      .prepare(
        `SELECT * FROM routines
         WHERE enabled = 1
           AND schedule_kind = 'git_push'
           AND (last_status IS NULL OR last_status != 'running')`,
      )
      .all() as Row[];
    return rows.map((r) => ({ ...rowRoutine(r), lastGitHead: (r.last_git_head as string | null) ?? null }));
  }

  setGitHead(id: string, head: string): void {
    this.db.prepare("UPDATE routines SET last_git_head = ? WHERE id = ?").run(head, id);
  }

  markRunStarted(id: string, now = new Date()): RoutineRun {
    const cur = this.get(id);
    if (!cur) throw new HttpError(404, "routine not found");
    const runId = newId();
    const iso = now.toISOString();
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare("INSERT INTO routine_runs (id, routine_id, status, post_id, summary, started_at, finished_at) VALUES (?,?,'running',NULL,'',?,NULL)")
        .run(runId, id, iso);
      this.db
        .prepare("UPDATE routines SET last_status = 'running', last_run_at = ?, last_error = NULL, updated_at = ? WHERE id = ?")
        .run(iso, iso, id);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return rowRun(this.db.prepare("SELECT * FROM routine_runs WHERE id = ?").get(runId) as Row);
  }

  markRunFinished(
    id: string,
    runId: string,
    outcome: { ok: boolean; postId?: string | null; summary?: string; error?: string | null; gitHead?: string },
    now = new Date(),
  ): Routine {
    const cur = this.get(id);
    if (!cur) throw new HttpError(404, "routine not found");
    const iso = now.toISOString();
    const status: RoutineStatus = outcome.ok ? "ok" : "error";
    const nextRunAt = cur.enabled ? computeNextRunAt(cur.scheduleKind, cur.scheduleExpr, now) : null;
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare("UPDATE routine_runs SET status = ?, post_id = ?, summary = ?, finished_at = ? WHERE id = ?")
        .run(status, outcome.postId ?? null, (outcome.summary ?? outcome.error ?? "").slice(0, 2000), iso, runId);
      this.db
        .prepare(
          `UPDATE routines
           SET last_status = ?, last_post_id = COALESCE(?, last_post_id), last_error = ?, next_run_at = ?,
               last_git_head = COALESCE(?, last_git_head), updated_at = ?
           WHERE id = ?`,
        )
        .run(status, outcome.postId ?? null, outcome.ok ? null : (outcome.error ?? "failed").slice(0, 1000), nextRunAt, outcome.gitHead ?? null, iso, id);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return this.get(id)!;
  }
}
