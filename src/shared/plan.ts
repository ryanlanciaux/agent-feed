import { Schema } from "effect";
import type { AgentsConfig } from "./agents.ts";

export interface PlanStep {
  /** 1-based position in the plan. */
  readonly index: number;
  readonly handle: string;
  readonly instruction: string;
  /** 1-based indices of earlier steps this step waits for. */
  readonly dependsOn: ReadonlyArray<number>;
}

export type MultiTagParse =
  | { readonly kind: "none" }
  | { readonly kind: "single"; readonly handle: string }
  | { readonly kind: "plan"; readonly steps: ReadonlyArray<PlanStep>; readonly preamble: string }
  | { readonly kind: "ambiguous"; readonly handles: ReadonlyArray<string>; readonly reason: string };

export const MAX_PLAN_STEPS = 8;
const FORMAT_MAX = 140;

/**
 * Blanks out ``` fences, `inline code` and lines starting with ">" by replacing
 * every char with a space (newlines kept), so string length and positions are
 * preserved.
 */
export function stripCodeAndQuotes(body: string): string {
  const blank = (s: string) => s.replace(/[^\n]/g, " ");
  let out = body.replace(/```[\s\S]*?(?:```|$)/g, blank);
  out = out.replace(/`[^`\n]*`/g, blank);
  out = out.replace(/^[ \t]*>.*$/gm, blank);
  return out;
}

// Mirrors MENTION_RE in agents.ts (duplicated to keep plan.ts free of a runtime import cycle).
const MENTION = /(^|[^A-Za-z0-9_@])@([a-z][a-z0-9_-]{0,31})/g;

const DONE = String.raw`(?:it['’]?s |that['’]?s |they['’]?re )?(?:done|finished)`;
const SEQ_SRC = String.raw`then|after that|afterwards|after|once ${DONE}|when ${DONE}|next|followed by`;
const PAR_SRC = String.raw`meanwhile|in parallel|at the same time|simultaneously|concurrently|both|while`;
const SEQ_RE = new RegExp(String.raw`\b(?:${SEQ_SRC})\b`, "i");
const PAR_RE = new RegExp(String.raw`\b(?:${PAR_SRC})\b`, "i");
const REVIEW_RE = /\b(?:review|test|verify|check|QA|audit|critique|look over|sanity-check|double-check)\b/i;

const NOISE_WORDS = String.raw`and then|and|${SEQ_SRC}|${PAR_SRC}`;
const LEAD_NOISE = new RegExp(String.raw`^(?:[\s,;&.:\-]+|(?:${NOISE_WORDS})\b)`, "i");
const TAIL_NOISE = new RegExp(String.raw`(?:[\s,;&.:\-]+|\b(?:${NOISE_WORDS}))$`, "i");

/** Trims connector noise from both ends; returns what was cut off the tail too. */
function trimNoise(s: string): { text: string; tail: string } {
  let text = s;
  for (let m = LEAD_NOISE.exec(text); m && m[0].length > 0; m = LEAD_NOISE.exec(text)) {
    text = text.slice(m[0].length);
  }
  let tail = "";
  for (let m = TAIL_NOISE.exec(text); m && m[0].length > 0; m = TAIL_NOISE.exec(text)) {
    tail = m[0] + tail;
    text = text.slice(0, text.length - m[0].length);
  }
  return { text: text.trim(), tail };
}

interface Mention {
  handle: string;
  start: number;
  end: number;
}

interface Group {
  handles: string[];
  instruction: string;
  /** Text around the group's mentions that may carry ordering markers. */
  context: string;
}

function isReviewLike(instruction: string): boolean {
  return REVIEW_RE.test(instruction.split(/\s+/).slice(0, 4).join(" "));
}

export function parseMultiTag(body: string, config: AgentsConfig): MultiTagParse {
  const cleaned = stripCodeAndQuotes(body);
  const enabled = new Set(config.agents.filter((a) => a.enabled).map((a) => a.handle));
  const mentions: Mention[] = [];
  for (const m of cleaned.matchAll(MENTION)) {
    const handle = m[2]!;
    if (!enabled.has(handle)) continue;
    const start = m.index + m[1]!.length;
    mentions.push({ handle, start, end: start + 1 + handle.length });
  }
  if (mentions.length === 0) return { kind: "none" };
  const distinct = [...new Set(mentions.map((m) => m.handle))];

  const preamble = cleaned.slice(0, mentions[0]!.start).trim();
  // One entry per mention: trimmed instruction + marker context (tail cut off the previous segment + own raw text).
  const segs = mentions.map((m, i) => {
    const raw = cleaned.slice(m.end, mentions[i + 1]?.start ?? cleaned.length);
    return { handle: m.handle, raw, ...trimNoise(raw) };
  });

  // Rule 4: adjacent mentions with no instruction share the next non-empty instruction.
  const groups: Group[] = [];
  let pending: string[] = [];
  let ctx = "";
  let prevTail = "";
  for (const s of segs) {
    pending.push(s.handle);
    ctx += ` ${prevTail} ${s.raw}`;
    prevTail = s.tail;
    if (s.text) {
      groups.push({ handles: [...new Set(pending)], instruction: s.text, context: ctx });
      pending = [];
      ctx = "";
    }
  }
  if (pending.length) {
    if (groups.length === 0) {
      return distinct.length === 1
        ? { kind: "single", handle: distinct[0]! }
        : { kind: "ambiguous", handles: distinct, reason: "no instruction text after the mentions" };
    }
    const last = groups[groups.length - 1]!;
    const dangling = pending.filter((h) => !last.handles.includes(h));
    if (dangling.length) {
      return {
        kind: "ambiguous",
        handles: distinct,
        reason: `no instruction for ${dangling.map((h) => `@${h}`).join(", ")}`,
      };
    }
  }

  const stepCount = groups.reduce((n, g) => n + g.handles.length, 0);
  if (stepCount === 1) return { kind: "single", handle: groups[0]!.handles[0]! };

  const steps: PlanStep[] = [];
  let prevIndices: number[] = [];
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi]!;
    let deps: number[] = [];
    if (gi > 0) {
      if (SEQ_RE.test(g.context)) deps = prevIndices;
      else if (PAR_RE.test(g.context)) deps = [];
      else if (isReviewLike(g.instruction)) deps = prevIndices;
      else {
        const prev = groups[gi - 1]!;
        return {
          kind: "ambiguous",
          handles: distinct,
          reason: `no ordering hint between ${prev.handles.map((h) => `@${h}`).join("/")} and ${g.handles
            .map((h) => `@${h}`)
            .join("/")}: say "then" or "in parallel"`,
        };
      }
    }
    const indices: number[] = [];
    for (const handle of g.handles) {
      const index = steps.length + 1;
      indices.push(index);
      steps.push({ index, handle, instruction: g.instruction, dependsOn: deps });
    }
    prevIndices = indices;
  }
  if (steps.length > MAX_PLAN_STEPS) {
    return { kind: "ambiguous", handles: distinct, reason: `too many steps (${steps.length} > ${MAX_PLAN_STEPS})` };
  }
  return { kind: "plan", steps, preamble };
}

export function formatPlan(steps: ReadonlyArray<PlanStep>): string {
  const independent = steps.filter((s) => s.dependsOn.length === 0).length;
  const lines = steps.map((s) => {
    const text = s.instruction.replace(/\s+/g, " ").trim();
    const short = text.length > FORMAT_MAX ? `${text.slice(0, FORMAT_MAX - 1)}…` : text;
    let suffix = "";
    if (s.dependsOn.length) suffix = ` (after ${s.dependsOn.join(", ")})`;
    else if (independent > 1) suffix = " (in parallel)";
    return `${s.index}. @${s.handle} ${short}${suffix}`;
  });
  return `Plan:\n${lines.join("\n")}\n`;
}

export const PlanJson = Schema.Struct({
  steps: Schema.Array(
    Schema.Struct({
      handle: Schema.String,
      instruction: Schema.String,
      dependsOn: Schema.optionalKey(Schema.Array(Schema.Int)),
    }),
  ),
});
export type PlanJson = typeof PlanJson.Type;

export function parsePlanJson(input: unknown, config: AgentsConfig): PlanStep[] {
  let value: unknown = input;
  if (typeof input === "string") {
    try {
      value = JSON.parse(input) as unknown;
    } catch {
      throw new Error("plan is not valid JSON");
    }
  }
  let plan: PlanJson;
  try {
    plan = Schema.decodeUnknownSync(PlanJson)(value);
  } catch (e) {
    throw new Error(`plan has invalid shape: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (plan.steps.length === 0) throw new Error("plan has no steps");
  if (plan.steps.length > MAX_PLAN_STEPS) {
    throw new Error(`plan has ${plan.steps.length} steps; maximum is ${MAX_PLAN_STEPS}`);
  }
  return plan.steps.map((s, i) => {
    const index = i + 1;
    const handle = s.handle.replace(/^@/, "");
    const agent = config.agents.find((a) => a.handle === handle);
    if (!agent) throw new Error(`step ${index}: unknown agent @${handle}`);
    if (!agent.enabled) throw new Error(`step ${index}: agent @${handle} is disabled`);
    const instruction = s.instruction.trim();
    if (!instruction) throw new Error(`step ${index}: empty instruction`);
    const dependsOn = [...new Set(s.dependsOn ?? [])].sort((a, b) => a - b);
    for (const d of dependsOn) {
      if (d < 1 || d >= index) throw new Error(`step ${index}: dependsOn ${d} must point to an earlier step (1-${index - 1})`);
    }
    return { index, handle, instruction, dependsOn };
  });
}
