import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { AgentStatus, Author, AuthorKind, Notification, NotificationKind, Post, ThreadNode, Thread } from "../src/shared/api.ts";
import type { ConfiguredAgent } from "../src/shared/agents.ts";
import { USER_HANDLE, USER_NAME } from "../src/shared/api.ts";

export interface FeedAuthor extends Author {
  readonly tabId: string | null;
  readonly owned: boolean;
  readonly model: string | null;
}

export interface FeedPost extends Post {
  readonly author: FeedAuthor;
  readonly final: boolean;
  readonly attention?: "ask" | "failed";
  readonly mentions: ReadonlyArray<string>;
}

export const HANDLE_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const MENTION_RE = /(^|[^A-Za-z0-9_@])@([a-z][a-z0-9_-]{0,31})/g;

const PALETTE = ["#1d9bf0", "#f91880", "#7856ff", "#ff7a00", "#00ba7c", "#ffd400", "#e0245e", "#17bf63", "#794bc4", "#f45d22"];
const EMOJI = ["🤖", "🛰️", "🦾", "🧠", "🔭", "⚙️", "🧪", "🪐", "🦉", "🐙", "🦊", "🐝"];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function defaultLook(handle: string, kind: AuthorKind, name: string): { avatar: string; color: string } {
  const h = hash(handle);
  const color = PALETTE[h % PALETTE.length]!;
  if (kind === "user") return { avatar: (name.trim()[0] ?? handle[0] ?? "?").toUpperCase(), color };
  return { avatar: EMOJI[(h >>> 8) % EMOJI.length]!, color };
}

let lastTs = 0;
let seq = 0;
export function newId(): string {
  const now = Date.now();
  if (now === lastTs) seq++;
  else {
    lastTs = now;
    seq = 0;
  }
  const rand = Math.floor(Math.random() * 36 * 36).toString(36).padStart(2, "0");
  return now.toString(36).padStart(9, "0") + seq.toString(36).padStart(2, "0") + rand;
}

export function parseMentions(body: string): string[] {
  const out = new Set<string>();
  for (const m of body.matchAll(MENTION_RE)) out.add(m[2]!);
  return [...out];
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS authors (
  id TEXT PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('user','agent')),
  avatar TEXT NOT NULL,
  color TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'idle',
  pane_id TEXT,
  tab_id TEXT,
  owned INTEGER NOT NULL DEFAULT 0,
  model TEXT,
  t3_url TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  author_id TEXT NOT NULL REFERENCES authors(id),
  parent_id TEXT REFERENCES posts(id),
  root_id TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  meta TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS posts_parent ON posts(parent_id);
CREATE INDEX IF NOT EXISTS posts_root ON posts(root_id);
CREATE INDEX IF NOT EXISTS posts_author ON posts(author_id, id);
CREATE INDEX IF NOT EXISTS posts_top ON posts(id) WHERE parent_id IS NULL;
CREATE TABLE IF NOT EXISTS notification_preferences (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  mode TEXT NOT NULL CHECK(mode IN ('all','important','action','off'))
);
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL UNIQUE REFERENCES posts(id),
  kind TEXT NOT NULL CHECK (kind IN ('reply','mention')),
  read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
`;

const SEED: ReadonlyArray<{ handle: string; name: string; kind: AuthorKind; bio: string; model: string | null }> = [
  { handle: USER_HANDLE, name: USER_NAME, kind: "user", bio: "", model: null },
  { handle: "dispatcher", name: "Dispatcher", kind: "agent", bio: "Opus dispatcher. Replies to your posts and spawns sub-agents for longer work.", model: "opus" },
  { handle: "scout", name: "Scout", kind: "agent", bio: "Proactive digests of recent work across ~/projects.", model: "sonnet" },
];

type Row = Record<string, string | number | null>;

const AUTHOR_COLS = "a.id AS a_id, a.handle AS a_handle, a.name AS a_name, a.kind AS a_kind, a.avatar AS a_avatar, a.color AS a_color, a.bio AS a_bio, a.status AS a_status, a.pane_id AS a_pane_id, a.tab_id AS a_tab_id, a.owned AS a_owned, a.model AS a_model, a.t3_url AS a_t3_url, a.created_at AS a_created_at";
const POST_SELECT = `SELECT p.id, p.author_id, p.parent_id, p.root_id, p.body, p.created_at, p.meta,
  (SELECT COUNT(*) FROM posts c WHERE c.parent_id = p.id) AS reply_count,
  (SELECT pa.handle FROM posts pp JOIN authors pa ON pa.id = pp.author_id WHERE pp.id = p.parent_id) AS parent_handle,
  ${AUTHOR_COLS}
  FROM posts p JOIN authors a ON a.id = p.author_id`;

function rowAuthor(r: Row, prefix: string): FeedAuthor {
  const g = (k: string) => r[prefix + k];
  return {
    id: String(g("id")),
    handle: String(g("handle")),
    name: String(g("name")),
    kind: g("kind") as AuthorKind,
    avatar: String(g("avatar")),
    color: String(g("color")),
    bio: String(g("bio") ?? ""),
    status: g("status") as AgentStatus,
    paneId: (g("pane_id") as string | null) ?? null,
    tabId: (g("tab_id") as string | null) ?? null,
    owned: Number(g("owned")) === 1,
    model: (g("model") as string | null) ?? null,
    t3Url: (g("t3_url") as string | null) ?? null,
    createdAt: String(g("created_at")),
  };
}

function rowPost(r: Row): FeedPost {
  const meta = JSON.parse(String(r.meta ?? "{}")) as { attention?: "ask" | "failed"; final?: boolean; choices?: string[]; mentions?: string[] };
  return {
    id: String(r.id),
    authorId: String(r.author_id),
    parentId: (r.parent_id as string | null) ?? null,
    rootId: String(r.root_id),
    body: String(r.body),
    createdAt: String(r.created_at),
    replyCount: Number(r.reply_count),
    author: rowAuthor(r, "a_"),
    parentAuthorHandle: (r.parent_handle as string | null) ?? null,
    final: meta.final === true,
    ...(meta.choices ? { choices: meta.choices } : {}),
    ...(meta.attention ? { attention: meta.attention } : {}),
    mentions: meta.mentions ?? [],
  };
}

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface AuthorPatch {
  name?: string;
  avatar?: string;
  color?: string;
  bio?: string;
  status?: AgentStatus;
  paneId?: string | null;
  tabId?: string | null;
  owned?: boolean;
  model?: string | null;
  t3Url?: string | null;
}

const STATUSES: ReadonlyArray<AgentStatus> = ["idle", "working", "done", "offline"];

export interface CreateResult {
  post: FeedPost;
  notification: Notification | null;
  createdAuthor: FeedAuthor | null;
}

export class FeedDb {
  readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.db.exec(SCHEMA);
    const cols = this.db.prepare("PRAGMA table_info(authors)").all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "t3_url")) this.db.exec("ALTER TABLE authors ADD COLUMN t3_url TEXT");
    for (const s of SEED) {
      if (!this.authorByHandle(s.handle)) this.insertAuthor(s.handle, s.kind, s.name, s.bio, s.model);
    }
  }

  close(): void {
    this.db.close();
  }

  private insertAuthor(handle: string, kind: AuthorKind, name: string, bio = "", model: string | null = null): FeedAuthor {
    const look = defaultLook(handle, kind, name);
    this.db
      .prepare("INSERT INTO authors (id, handle, name, kind, avatar, color, bio, status, model, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(newId(), handle, name, kind, look.avatar, look.color, bio, "idle", model, new Date().toISOString());
    return this.authorByHandle(handle)!;
  }

  authorByHandle(handle: string): FeedAuthor | null {
    const r = this.db.prepare(`SELECT ${AUTHOR_COLS} FROM authors a WHERE a.handle = ?`).get(handle) as Row | undefined;
    return r ? rowAuthor(r, "a_") : null;
  }

  authors(): FeedAuthor[] {
    const rows = this.db.prepare(`SELECT ${AUTHOR_COLS} FROM authors a ORDER BY a.kind DESC, a.handle`).all() as Row[];
    return rows.map((r) => rowAuthor(r, "a_"));
  }

  ensureAgent(handle: string): { author: FeedAuthor; created: boolean } {
    const existing = this.authorByHandle(handle);
    if (existing) return { author: existing, created: false };
    if (!HANDLE_RE.test(handle)) throw new HttpError(400, `invalid handle: ${handle}`);
    const name = handle.charAt(0).toUpperCase() + handle.slice(1);
    return { author: this.insertAuthor(handle, "agent", name), created: true };
  }

  patchAuthor(handle: string, patch: AuthorPatch): { author: FeedAuthor; created: boolean } {
    const { created } = this.ensureAgent(handle);
    const sets: string[] = [];
    const vals: Array<string | number | null> = [];
    const str = (k: keyof AuthorPatch, col: string, max: number, nullable: boolean) => {
      const v = patch[k];
      if (v === undefined) return;
      if (v === null && nullable) {
        sets.push(`${col} = ?`);
        vals.push(null);
        return;
      }
      if (typeof v !== "string" || v.length > max) throw new HttpError(400, `invalid ${k}`);
      sets.push(`${col} = ?`);
      vals.push(v);
    };
    str("name", "name", 80, false);
    str("avatar", "avatar", 32, false);
    str("color", "color", 32, false);
    str("bio", "bio", 500, false);
    str("paneId", "pane_id", 64, true);
    str("tabId", "tab_id", 64, true);
    str("model", "model", 64, true);
    if (typeof patch.t3Url === "string" && !/^https?:\/\//.test(patch.t3Url)) throw new HttpError(400, "invalid t3Url");
    str("t3Url", "t3_url", 512, true);
    if (patch.status !== undefined) {
      if (!STATUSES.includes(patch.status)) throw new HttpError(400, "invalid status");
      sets.push("status = ?");
      vals.push(patch.status);
    }
    if (patch.owned !== undefined) {
      if (typeof patch.owned !== "boolean") throw new HttpError(400, "invalid owned");
      sets.push("owned = ?");
      vals.push(patch.owned ? 1 : 0);
    }
    if (sets.length) this.db.prepare(`UPDATE authors SET ${sets.join(", ")} WHERE handle = ?`).run(...vals, handle);
    return { author: this.authorByHandle(handle)!, created };
  }


  upsertConfigured(agent: ConfiguredAgent): FeedAuthor {
    const bio = agent.role.replace(/\s+/g, " ").slice(0, 240);
    if (!this.authorByHandle(agent.handle)) this.insertAuthor(agent.handle, "agent", agent.name, bio, agent.model.trim() || agent.kind);
    const { author } = this.patchAuthor(agent.handle, {
      name: agent.name,
      avatar: agent.avatar.slice(0, 32),
      color: agent.color,
      bio,
      model: agent.model.trim() || agent.kind,
    });
    return author;
  }

  postById(id: string): FeedPost | null {
    const r = this.db.prepare(`${POST_SELECT} WHERE p.id = ?`).get(id) as Row | undefined;
    return r ? rowPost(r) : null;
  }

  notificationMode() {
    return String(this.db.prepare("SELECT mode FROM notification_preferences WHERE id=1").get()?.mode ?? "all");
  }

  setNotificationMode(mode: string) {
    if (!["all", "important", "action", "off"].includes(mode)) throw new HttpError(400, "Invalid notification preference");
    this.db.prepare("INSERT OR REPLACE INTO notification_preferences VALUES(1,?)").run(mode);
  }

  createPost(input: { body: string; parentId?: string | null; as?: string; attention?: "ask" | "failed"; final?: boolean; choices?: readonly string[] }, onInsert?: (id: string) => void): CreateResult {
    const body = typeof input.body === "string" ? input.body.trim() : "";
    if (!body) throw new HttpError(400, "body is required");
    if (body.length > 20000) throw new HttpError(400, "body too long");
    const handle = (input.as ?? USER_HANDLE).trim().toLowerCase();
    let rootId: string;
    const id = newId();
    const parentId = input.parentId ?? null;
    let parent: FeedPost | null = null;
    if (parentId) {
      parent = this.postById(parentId);
      if (!parent) throw new HttpError(404, `parent post not found: ${parentId}`);
      rootId = parent.rootId;
    } else rootId = id;
    const { author, created } = this.ensureAgent(handle);
    const mentions = parseMentions(body);
    const choices = input.choices;
    if (choices && (input.attention !== "ask" || choices.length < 2 || choices.length > 8 ||
        choices.some(c => !c.trim() || c.length > 160 || /[\r\n]/.test(c)) || new Set(choices).size !== choices.length))
      throw new HttpError(400, "Use 2–8 distinct options of up to 160 characters with an ask.");
    const meta = JSON.stringify({ ...(choices ? { choices } : {}), ...(input.attention ? { attention: input.attention } : {}), ...(input.final ? { final: true } : {}), ...(mentions.length ? { mentions } : {}) });
    const now = new Date().toISOString();
    let notifKind: NotificationKind | null = null;
    if (author.kind !== "user") {
      const mode = this.notificationMode();
      const alert = mode === "all" || (mode !== "off" && (input.attention ||
        (mode === "important" && (input.final || mentions.includes(USER_HANDLE)))));
      if (!alert) notifKind = null;
      else if (parent && parent.author.kind === "user" && parent.author.handle === USER_HANDLE) notifKind = "reply";
      else if (mentions.includes(USER_HANDLE)) notifKind = "mention";
      else if ((input.final || input.attention) && parent && this.postById(rootId)?.author.handle === USER_HANDLE) notifKind = "reply";
    }
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare("INSERT INTO posts (id, author_id, parent_id, root_id, body, created_at, meta) VALUES (?,?,?,?,?,?,?)")
        .run(id, author.id, parentId, rootId, body, now, meta);
      onInsert?.(id);
      if (notifKind) {
        this.db.prepare("INSERT INTO notifications (id, post_id, kind, read, created_at) VALUES (?,?,?,0,?)").run(newId(), id, notifKind, now);
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    const post = this.postById(id)!;
    const notification = notifKind ? this.notificationForPost(id) : null;
    return { post, notification, createdAuthor: created ? author : null };
  }

  feed(before: string | null, limit: number): FeedPost[] {
    const lim = Math.max(1, Math.min(200, Number.isFinite(limit) ? limit : 50));
    const rows = before
      ? (this.db.prepare(`${POST_SELECT} WHERE p.parent_id IS NULL AND p.created_at < ? ORDER BY p.id DESC LIMIT ?`).all(before, lim) as Row[])
      : (this.db.prepare(`${POST_SELECT} WHERE p.parent_id IS NULL ORDER BY p.id DESC LIMIT ?`).all(lim) as Row[]);
    return rows.map(rowPost);
  }

  // Rank conversations by the most recent descendant. Keep unanswered requests
  // and active roots visible even after they fall outside the recent window.
  activityRoots(active: string[]): FeedPost[] {
    return (this.db.prepare(`${POST_SELECT} WHERE p.id IN (
      SELECT root_id FROM (SELECT root_id, MAX(id) AS latest FROM posts GROUP BY root_id ORDER BY latest DESC LIMIT 100)
      UNION SELECT root_id FROM posts WHERE id IN (SELECT value FROM json_each(?))
      UNION SELECT q.root_id FROM posts q WHERE json_extract(q.meta, '$.attention') IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM posts r JOIN authors u ON u.id=r.author_id WHERE r.parent_id=q.id AND u.kind='user')
    )`).all(JSON.stringify(active)) as Row[]).map(rowPost);
  }

  activityPosts(roots: string[]): FeedPost[] {
    return (this.db.prepare(`${POST_SELECT} WHERE p.root_id IN (SELECT value FROM json_each(?))
      AND p.parent_id IS NOT NULL ORDER BY p.id`).all(JSON.stringify(roots)) as Row[]).map(rowPost);
  }

  // Keep older artifacts on Home when a newer reply replaces the thread preview.
  artifactReplies(roots: string[], visible: string[]): FeedPost[] {
    return (this.db.prepare(`${POST_SELECT} WHERE p.parent_id IS NOT NULL
      AND p.root_id IN (SELECT value FROM json_each(?))
      AND p.id NOT IN (SELECT value FROM json_each(?))
      AND (EXISTS (SELECT 1 FROM media m WHERE m.post_id=p.id)
        OR EXISTS (SELECT 1 FROM explainers e WHERE e.post_id=p.id)
        OR EXISTS (SELECT 1 FROM post_blocks b WHERE b.post_id=p.id)) ORDER BY p.id DESC`)
      .all(JSON.stringify(roots), JSON.stringify(visible)) as Row[]).map(rowPost);
  }

  thread(id: string): Thread | null {
    const target = this.postById(id);
    if (!target) return null;
    const all = (this.db.prepare(`${POST_SELECT} WHERE p.root_id = ? ORDER BY p.id ASC`).all(target.rootId) as Row[]).map(rowPost);
    const byId = new Map(all.map((p) => [p.id, p]));
    const children = new Map<string, FeedPost[]>();
    for (const p of all) {
      if (!p.parentId) continue;
      const list = children.get(p.parentId) ?? [];
      list.push(p);
      children.set(p.parentId, list);
    }
    const build = (p: FeedPost): ThreadNode => ({ post: p, replies: (children.get(p.id) ?? []).map(build) });
    const ancestors: FeedPost[] = [];
    let cur = target.parentId ? byId.get(target.parentId) : undefined;
    while (cur) {
      ancestors.unshift(cur);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return { ancestors, node: build(byId.get(id) ?? target) };
  }

  dispatchPage(since: string, after: string): FeedPost[] {
    const rows = this.db.prepare(`${POST_SELECT} WHERE a.handle = ? AND p.created_at >= ? AND p.id > ? ORDER BY p.id LIMIT 100`)
      .all(USER_HANDLE, since, after) as Row[];
    return rows.map(rowPost);
  }

  profile(handle: string, limit = 100): { author: FeedAuthor; posts: FeedPost[] } | null {
    const author = this.authorByHandle(handle);
    if (!author) return null;
    const rows = this.db.prepare(`${POST_SELECT} WHERE p.author_id = ? ORDER BY p.id DESC LIMIT ?`).all(author.id, limit) as Row[];
    return { author, posts: rows.map(rowPost) };
  }

  private notifRow(r: Row): Notification {
    return {
      id: String(r.n_id),
      kind: r.n_kind as NotificationKind,
      read: Number(r.n_read) === 1,
      createdAt: String(r.n_created_at),
      post: rowPost(r),
    };
  }

  private notifSelect(where: string): string {
    return `SELECT n.id AS n_id, n.kind AS n_kind, n.read AS n_read, n.created_at AS n_created_at, q.* FROM notifications n
      JOIN (${POST_SELECT}) q ON q.id = n.post_id ${where}`;
  }

  notificationForPost(postId: string): Notification | null {
    const r = this.db.prepare(this.notifSelect("WHERE n.post_id = ?")).get(postId) as Row | undefined;
    return r ? this.notifRow(r) : null;
  }

  notifications(limit = 100): Notification[] {
    const rows = this.db.prepare(this.notifSelect("ORDER BY n.id DESC LIMIT ?")).all(limit) as Row[];
    return rows.map((r) => this.notifRow(r));
  }

  unread(): number {
    const r = this.db.prepare("SELECT COUNT(*) AS c FROM notifications WHERE read = 0").get() as Row;
    return Number(r.c);
  }

  markRead(ids: ReadonlyArray<string> | undefined): number {
    if (ids === undefined) this.db.prepare("UPDATE notifications SET read = 1 WHERE read = 0").run();
    else {
      const stmt = this.db.prepare("UPDATE notifications SET read = 1 WHERE id = ?");
      for (const id of ids) stmt.run(String(id));
    }
    return this.unread();
  }
}
