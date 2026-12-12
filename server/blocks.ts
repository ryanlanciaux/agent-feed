import { Schema } from "effect";
import type { DatabaseSync } from "node:sqlite";
import { BlockInput, personalList, type ReplyBlock } from "../src/shared/blocks.ts";
import { HttpError } from "./db.ts";
import { TodoStore } from "./todos.ts";
import { USER_HANDLE } from "../src/shared/api.ts";
import type { TodoList } from "../src/shared/todos.ts";

export class BlockStore {
  readonly db: DatabaseSync;
  readonly todos: TodoStore;
  constructor(db: DatabaseSync) {
    this.db = db;
    this.todos = new TodoStore(db);
    db.exec("CREATE TABLE IF NOT EXISTS saved_posts(post_id TEXT PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE)");
    db.exec("CREATE TABLE IF NOT EXISTS post_blocks(post_id TEXT PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE, payload TEXT NOT NULL)");
  }

  saved() {
    return this.db.prepare(`SELECT p.id, coalesce(e.title,substr(p.body,1,180)) AS title,
        coalesce(e.kind, (SELECT kind FROM media WHERE post_id=p.id LIMIT 1),
          (SELECT json_extract(value,'$.type') FROM json_each(b.payload)
           WHERE json_extract(value,'$.type') IN ('diagram','diff') LIMIT 1), 'post') AS kind,
        s.post_id IS NOT NULL AS pinned, p.created_at AS createdAt
      FROM posts p LEFT JOIN saved_posts s ON p.id=s.post_id
      LEFT JOIN explainers e ON e.post_id=p.id LEFT JOIN post_blocks b ON b.post_id=p.id
      WHERE s.post_id IS NOT NULL OR e.id IS NOT NULL OR EXISTS(SELECT 1 FROM media WHERE post_id=p.id)
        OR EXISTS(SELECT 1 FROM json_each(b.payload) WHERE json_extract(value,'$.type') IN ('diagram','diff'))
      ORDER BY pinned DESC, p.id DESC`).all().map(row => ({ ...row, pinned: !!row.pinned }));
  }

  pin(id: string, pinned: boolean) {
    this.db.prepare(pinned ? "INSERT OR IGNORE INTO saved_posts VALUES(?)" : "DELETE FROM saved_posts WHERE post_id=?").run(id);
  }

  prepare(raw: unknown, text: string, owner: string, media: boolean) {
    const personal = owner === USER_HANDLE && raw === undefined && personalList(text);
    if (raw === undefined && !personal) return;
    let blocks: readonly BlockInput[];
    try { blocks = Schema.decodeUnknownSync(Schema.Array(BlockInput), { onExcessProperty: "error" })(personal ? [personal] : raw); }
    catch { throw new HttpError(400, "Invalid reply blocks."); }
    if (!blocks.length || blocks.length > 24 || JSON.stringify(blocks).length > 500000)
      throw new HttpError(400, "Use 1–24 blocks up to 500 KB.");
    const galleries = blocks.filter(b => b.type === "gallery");
    if (galleries.length > 1 || (galleries.length && !media)) throw new HttpError(400, "Provide media for a single gallery.");
    for (const b of blocks) {
      if (b.type === "diagram" && (!b.steps.length || b.steps.some(s => !s.svg?.trim().startsWith("<svg"))))
        throw new HttpError(400, "A diagram needs SVG steps.");
      if (b.type === "diff" && !b.sections.length) throw new HttpError(400, "A diff needs annotated sections.");
    }
    const ordered = [...blocks];
    if (!personal && text && !ordered.some(b => b.type === "markdown" || (b.type === "todo" && "title" in b && b.title === text))) ordered.unshift({ type: "markdown", text });
    if (media && !galleries.length) ordered.push({ type: "gallery" });
    return (postId: string) => {
      const saved = ordered.map((b): ReplyBlock => {
        if (b.type !== "todo") return b;
        const list = "id" in b ? this.todos.get(b.id) : this.todos.create(postId, owner, b.title, b.items);
        return { type: "todo", id: list.id };
      });
      this.db.prepare("INSERT INTO post_blocks VALUES(?,?)").run(postId, JSON.stringify(saved));
    };
  }

  forPosts(ids: string[]) {
    const map = new Map<string, readonly ReplyBlock[]>();
    if (!ids.length) return map;
    const rows = this.db.prepare("SELECT post_id,payload FROM post_blocks WHERE post_id IN (" + ids.map(() => "?").join(",") + ")").all(...ids);
    for (const row of rows) map.set(String(row.post_id), JSON.parse(String(row.payload)));
    return map;
  }
  attachAll<T extends { id: string }>(posts: readonly T[]) {
    const blocks = this.forPosts(posts.map(p => p.id));
    return posts.map(p => blocks.has(p.id) ? { ...p, blocks: blocks.get(p.id)! } : p);
  }
}

export function findLists(lists: TodoList[], query: string) {
  const terms = query.toLowerCase().match(/[\p{L}\d_-]+/gu) ?? [];
  const words = terms.filter(t => !/^(?:what|s|are|the|a|to|for|do|show|me|my|where|find|list|lists|is|left|on|open|todo|todos|tasks|to-do|todolist|checklist|did|i|can|you|please|remind|of|pull|up|recall|in)$/.test(t));
  const ranked = lists.map(list => {
    const data = [list.title, list.owner, ...list.items.flatMap(i => [i.text, i.assignee])].join(" ").toLowerCase();
    return { list, score: words.filter(w => data.includes(w)).length };
  });
  const own = /\bmy\b/i.test(query);
  const agent = query.match(/@([a-z][a-z0-9_-]*)/i)?.[1]?.toLowerCase();
  return ranked.filter(({ list }) => (!own || list.owner === USER_HANDLE || list.items.some(i => i.assignee === USER_HANDLE))
    && (!agent || list.owner === agent || list.items.some(i => i.assignee === agent)))
    .sort((a,b) => b.score - a.score || b.list.updatedAt.localeCompare(a.list.updatedAt))
    .slice(0,5).map(r => r.list);
}
