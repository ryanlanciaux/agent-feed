import { Schema } from "effect";

export const RoutineScheduleKind = Schema.Literals(["interval", "cron", "git_push", "manual"]);
export type RoutineScheduleKind = typeof RoutineScheduleKind.Type;

export const RoutineStatus = Schema.Literals(["ok", "error", "running"]);
export type RoutineStatus = typeof RoutineStatus.Type;

export const Routine = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  agentHandle: Schema.String,
  prompt: Schema.String,
  scheduleKind: RoutineScheduleKind,
  scheduleExpr: Schema.String,
  cwd: Schema.NullOr(Schema.String),
  enabled: Schema.Boolean,
  lastRunAt: Schema.NullOr(Schema.String),
  nextRunAt: Schema.NullOr(Schema.String),
  lastStatus: Schema.NullOr(RoutineStatus),
  lastPostId: Schema.NullOr(Schema.String),
  lastError: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type Routine = typeof Routine.Type;

export const RoutineRun = Schema.Struct({
  id: Schema.String,
  routineId: Schema.String,
  status: RoutineStatus,
  postId: Schema.NullOr(Schema.String),
  summary: Schema.String,
  startedAt: Schema.String,
  finishedAt: Schema.NullOr(Schema.String),
});
export type RoutineRun = typeof RoutineRun.Type;

export const RoutinesList = Schema.Struct({
  routines: Schema.Array(Routine),
});
export type RoutinesList = typeof RoutinesList.Type;

export const CreateRoutineRequest = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1)).check(Schema.isMaxLength(120)),
  agentHandle: Schema.String.check(Schema.isMinLength(1)).check(Schema.isMaxLength(40)),
  prompt: Schema.String.check(Schema.isMinLength(1)).check(Schema.isMaxLength(8000)),
  scheduleKind: RoutineScheduleKind,
  scheduleExpr: Schema.String.check(Schema.isMaxLength(120)),
  cwd: Schema.optionalKey(Schema.NullOr(Schema.String)),
  enabled: Schema.optionalKey(Schema.Boolean),
});
export type CreateRoutineRequest = typeof CreateRoutineRequest.Type;

/** Parse human interval expressions like "15m", "2h", "1d", "30s". Returns ms or null if invalid. */
export function parseIntervalMs(expr: string): number | null {
  const m = expr.trim().match(/^(\d+)\s*([smhd])$/i);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = m[2]!.toLowerCase();
  const mult = unit === "s" ? 1000 : unit === "m" ? 60_000 : unit === "h" ? 3_600_000 : 86_400_000;
  return Math.max(10_000, n * mult);
}

interface CronField {
  readonly values: ReadonlySet<number>;
}

function parseCronField(raw: string, min: number, max: number): CronField | null {
  const values = new Set<number>();
  const parts = raw.trim().split(",");
  if (!parts.length) return null;
  for (const part of parts) {
    const stepSplit = part.trim().split("/");
    if (stepSplit.length > 2) return null;
    const rangeStr = stepSplit[0]!;
    const step = stepSplit[1] !== undefined ? Number(stepSplit[1]) : 1;
    if (!Number.isInteger(step) || step <= 0) return null;
    let start = min;
    let end = max;
    if (rangeStr === "*") {
      // full range
    } else if (rangeStr.includes("-")) {
      const [a, b, ...extra] = rangeStr.split("-");
      if (extra.length) return null;
      start = Number(a);
      end = Number(b);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) return null;
    } else {
      const single = Number(rangeStr);
      if (!Number.isInteger(single) || single < min || single > max) return null;
      start = single;
      end = stepSplit[1] !== undefined ? max : single;
    }
    for (let v = start; v <= end; v += step) values.add(v);
  }
  return values.size > 0 ? { values } : null;
}

export interface ParsedCron {
  readonly minute: CronField;
  readonly hour: CronField;
  readonly dom: CronField;
  readonly month: CronField;
  readonly dow: CronField;
}

/** Standard 5-field cron: minute(0-59) hour(0-23) dom(1-31) month(1-12) dow(0-6, 0=Sun). */
export function parseCron(expr: string): ParsedCron | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const minute = parseCronField(parts[0]!, 0, 59);
  const hour = parseCronField(parts[1]!, 0, 23);
  const dom = parseCronField(parts[2]!, 1, 31);
  const month = parseCronField(parts[3]!, 1, 12);
  const dow = parseCronField(parts[4]!.replace(/\b7\b/g, "0"), 0, 6);
  if (!minute || !hour || !dom || !month || !dow) return null;
  return { minute, hour, dom, month, dow };
}

export function cronMatches(cron: ParsedCron, date: Date): boolean {
  return (
    cron.minute.values.has(date.getMinutes()) &&
    cron.hour.values.has(date.getHours()) &&
    cron.dom.values.has(date.getDate()) &&
    cron.month.values.has(date.getMonth() + 1) &&
    cron.dow.values.has(date.getDay())
  );
}

/** Find next matching timestamp strictly after `from` (up to 366 days ahead). */
export function nextCronAfter(expr: string, from: Date = new Date()): Date | null {
  const cron = parseCron(expr);
  if (!cron) return null;
  const cur = new Date(from.getTime());
  cur.setSeconds(0, 0);
  cur.setMinutes(cur.getMinutes() + 1);
  const limit = from.getTime() + 366 * 86_400_000;
  while (cur.getTime() <= limit) {
    if (!cron.month.values.has(cur.getMonth() + 1)) {
      cur.setMonth(cur.getMonth() + 1, 1);
      cur.setHours(0, 0, 0, 0);
      continue;
    }
    if (!cron.dom.values.has(cur.getDate()) || !cron.dow.values.has(cur.getDay())) {
      cur.setDate(cur.getDate() + 1);
      cur.setHours(0, 0, 0, 0);
      continue;
    }
    if (!cron.hour.values.has(cur.getHours())) {
      cur.setHours(cur.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (!cron.minute.values.has(cur.getMinutes())) {
      cur.setMinutes(cur.getMinutes() + 1, 0, 0);
      continue;
    }
    return cur;
  }
  return null;
}

export function validateSchedule(kind: RoutineScheduleKind, expr: string): string | null {
  const trimmed = expr.trim();
  if (kind === "manual") return null;
  if (kind === "interval") {
    return parseIntervalMs(trimmed) ? null : "interval must look like 15m, 2h, or 1d";
  }
  if (kind === "cron") {
    return parseCron(trimmed) ? null : "cron must be a valid 5-field expression (e.g. '0 9 * * 1-5')";
  }
  if (kind === "git_push") {
    return trimmed ? null : "git_push schedule requires a repo name or '*'";
  }
  return `unknown schedule kind: ${String(kind)}`;
}

export function computeNextRunAt(kind: RoutineScheduleKind, expr: string, from: Date = new Date()): string | null {
  if (kind === "manual" || kind === "git_push") return null;
  if (kind === "interval") {
    const ms = parseIntervalMs(expr);
    return ms ? new Date(from.getTime() + ms).toISOString() : null;
  }
  if (kind === "cron") {
    const next = nextCronAfter(expr, from);
    return next ? next.toISOString() : null;
  }
  return null;
}
