import type { DatabaseSync } from "node:sqlite";
import type { Explainer, ExplainerKind, ExplainerSection, ExplainerStats, ExplainerStep } from "../src/shared/explainer.ts";
import { newId } from "./db.ts";

const EXPLAINERS_SCHEMA = `
CREATE TABLE IF NOT EXISTS explainers (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL UNIQUE REFERENCES posts(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('architecture','walkthrough','diff','investigation','plan')),
  payload TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS walkthrough_views (
  post_id TEXT PRIMARY KEY REFERENCES explainers(post_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS explainers_post ON explainers(post_id);
`;

type Row = Record<string, string | number | bigint | null>;

interface ExplainerPayload {
  sections: ReadonlyArray<ExplainerSection>;
  steps?: ReadonlyArray<ExplainerStep>;
  stats?: ExplainerStats;
  diagram?: string;
}

function rowExplainer(r: Row): Explainer {
  let payload: ExplainerPayload = { sections: [] };
  try {
    const parsed = JSON.parse(String(r.payload ?? "{}")) as Partial<ExplainerPayload>;
    payload = {
      sections: Array.isArray(parsed.sections) ? parsed.sections : [],
      ...(Array.isArray(parsed.steps) && parsed.steps.length ? { steps: parsed.steps } : {}),
      ...(parsed.stats ? { stats: parsed.stats } : {}),
      ...(typeof parsed.diagram === "string" && parsed.diagram ? { diagram: parsed.diagram } : {}),
    };
  } catch {
    payload = { sections: [] };
  }
  return {
    id: String(r.id),
    postId: String(r.post_id),
    title: String(r.title),
    summary: String(r.summary),
    kind: r.kind as ExplainerKind,
    sections: payload.sections,
    ...(payload.steps ? { steps: payload.steps } : {}),
    ...(payload.stats ? { stats: payload.stats } : {}),
    ...(payload.diagram ? { diagram: payload.diagram } : {}),
    createdAt: String(r.created_at),
  };
}

export class ExplainerStore {
  readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(EXPLAINERS_SCHEMA);
  }

  add(input: {
    postId: string;
    title: string;
    summary: string;
    kind?: ExplainerKind;
    sections?: ReadonlyArray<ExplainerSection>;
    steps?: ReadonlyArray<ExplainerStep>;
    stats?: ExplainerStats;
    diagram?: string;
  }): Explainer {
    const id = newId();
    const now = new Date().toISOString();
    const kind: ExplainerKind = input.kind ?? "walkthrough";
    const payload: ExplainerPayload = {
      sections: input.sections ?? [],
      ...(input.steps?.length ? { steps: input.steps } : {}),
      ...(input.stats ? { stats: input.stats } : {}),
      ...(input.diagram?.trim() ? { diagram: input.diagram.trim() } : {}),
    };
    this.db
      .prepare(
        `INSERT INTO explainers (id, post_id, title, summary, kind, payload, created_at)
         VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(post_id) DO UPDATE SET title=excluded.title, summary=excluded.summary, kind=excluded.kind, payload=excluded.payload`,
      )
      .run(id, input.postId, input.title.trim(), input.summary.trim(), kind, JSON.stringify(payload), now);
    this.db.prepare("DELETE FROM walkthrough_views WHERE post_id = ?").run(input.postId);
    return this.forPost(input.postId)!;
  }

  // Return only the index. The thread loads the full SVGs on demand.
  walkthroughs() {
    return this.db.prepare(`SELECT e.post_id AS postId, e.title, e.summary, e.created_at AS createdAt,
      json_array_length(e.payload, '$.steps') AS steps, v.post_id AS viewed
      FROM explainers e LEFT JOIN walkthrough_views v USING(post_id)
      WHERE e.kind='walkthrough' AND json_extract(e.payload, '$.steps[0].svg') IS NOT NULL
      ORDER BY e.created_at DESC, e.post_id DESC`).all().map(({ viewed, ...row }) => ({ ...row, seen: viewed !== null }));
  }

  markViewed(id: string) {
    const item = this.get(id);
    if (item?.kind !== "walkthrough" || !item.steps?.[0]?.svg) return null;
    return this.db.prepare("INSERT OR IGNORE INTO walkthrough_views VALUES (?)").run(item.postId).changes !== 0;
  }

  get(id: string): Explainer | null {
    const r = this.db.prepare("SELECT * FROM explainers WHERE id = ?").get(id) as Row | undefined;
    return r ? rowExplainer(r) : null;
  }

  forPost(postId: string): Explainer | null {
    const r = this.db.prepare("SELECT * FROM explainers WHERE post_id = ?").get(postId) as Row | undefined;
    return r ? rowExplainer(r) : null;
  }

  forPosts(ids: ReadonlyArray<string>): Map<string, Explainer> {
    const map = new Map<string, Explainer>();
    if (!ids.length) return map;
    const ph = ids.map(() => "?").join(",");
    const rows = this.db.prepare(`SELECT * FROM explainers WHERE post_id IN (${ph})`).all(...ids) as Row[];
    for (const r of rows) {
      const e = rowExplainer(r);
      map.set(e.postId, e);
    }
    return map;
  }

  attach<T extends { id: string; explainer?: Explainer }>(post: T): T {
    const explainer = this.forPost(post.id);
    return explainer ? { ...post, explainer } : post;
  }

  attachAll<T extends { id: string; explainer?: Explainer }>(posts: ReadonlyArray<T>): T[] {
    const map = this.forPosts(posts.map((p) => p.id));
    return posts.map((p) => {
      const explainer = map.get(p.id);
      return explainer ? { ...p, explainer } : p;
    });
  }
}
