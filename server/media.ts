import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { newId, type FeedPost } from "./db.ts";
import type { Media, MediaKind } from "../src/shared/api.ts";

const MEDIA_SCHEMA = `
CREATE TABLE IF NOT EXISTS media (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id),
  kind TEXT NOT NULL CHECK (kind IN ('reel','video','image')),
  file TEXT NOT NULL,
  mime TEXT NOT NULL,
  caption TEXT NOT NULL DEFAULT '',
  width INTEGER,
  height INTEGER,
  duration_ms INTEGER,
  card_id TEXT,
  card_url TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS media_post ON media(post_id);
CREATE INDEX IF NOT EXISTS media_kind_created ON media(kind, created_at);
CREATE TABLE IF NOT EXISTS reel_seen (
  media_id TEXT PRIMARY KEY REFERENCES media(id),
  seen_at TEXT NOT NULL
);
`;

type Row = Record<string, string | number | bigint | null>;

export function defaultCardUrl(cardId: string): string {
  const base = (process.env.FEED_KANBAN_URL ?? "http://localhost:4317").replace(/\/+$/, "");
  // The viewer has no per-card detail deep link. ?q= pre-fills board search (work_id / card id).
  return `${base}/?q=${encodeURIComponent(cardId)}`;
}

export function defaultPostUrl(postId: string): string {
  const base = (process.env.FEED_WEB_URL ?? `http://localhost:${process.env.FEED_WEB_PORT ?? 5360}`).replace(/\/+$/, "");
  return `${base}/post/${encodeURIComponent(postId)}`;
}

export class MediaStore {
  readonly db: DatabaseSync;
  readonly dir: string;
  constructor(db: DatabaseSync, dir: string) {
    this.db = db;
    this.dir = dir;
    mkdirSync(this.dir, { recursive: true });
    this.db.exec(MEDIA_SCHEMA);
  }

  forPosts(ids: ReadonlyArray<string>): Map<string, Media[]> {
    const map = new Map<string, Media[]>();
    if (!ids.length) return map;
    const ph = ids.map(() => "?").join(",");
    const rows = this.db.prepare(`SELECT * FROM media WHERE post_id IN (${ph}) ORDER BY id`).all(...ids) as Row[];
    for (const r of rows) {
      const item = this.toMedia(r);
      const list = map.get(item.postId) ?? [];
      list.push(item.media);
      map.set(item.postId, list);
    }
    return map;
  }

  forPost(id: string): Media[] {
    return this.forPosts([id]).get(id) ?? [];
  }

  attach<T extends { id: string; media?: ReadonlyArray<Media> }>(post: T): T {
    const media = this.forPost(post.id);
    return media.length ? { ...post, media } : post;
  }

  attachAll<T extends { id: string; media?: ReadonlyArray<Media> }>(posts: ReadonlyArray<T>): T[] {
    const map = this.forPosts(posts.map((p) => p.id));
    return posts.map((p) => {
      const media = map.get(p.id);
      return media?.length ? { ...p, media } : p;
    });
  }

  get(id: string): { media: Media; file: string; mime: string } | null {
    const r = this.db.prepare("SELECT * FROM media WHERE id = ?").get(id) as Row | undefined;
    if (!r) return null;
    const { media, file, mime } = this.toMedia(r);
    const path = resolve(this.dir, file);
    if (!path.startsWith(resolve(this.dir) + "/") && path !== resolve(this.dir, file)) return null;
    if (!existsSync(path)) return null;
    return { media, file: path, mime };
  }

  /** Every reel, newest first, with whether the user has watched it. The app has one user, so seen state is global. */
  reels(limit = 200): Array<{ postId: string; media: Media; seen: boolean }> {
    const lim = Math.max(1, Math.min(500, limit));
    const rows = this.db
      .prepare(
        `SELECT m.*, (s.media_id IS NOT NULL) AS seen
         FROM media m LEFT JOIN reel_seen s ON s.media_id = m.id
         WHERE m.kind = 'reel' ORDER BY m.id DESC LIMIT ?`,
      )
      .all(lim) as Row[];
    return rows.map((r) => {
      const x = this.toMedia(r);
      return { media: x.media, postId: x.postId, seen: Number(r.seen) === 1 };
    });
  }

  /** Returns false when the reel does not exist; true once it is recorded as seen (idempotent). */
  markSeen(mediaId: string): { exists: boolean; changed: boolean } {
    const found = this.db.prepare("SELECT 1 AS ok FROM media WHERE id = ? AND kind = 'reel'").get(mediaId);
    if (!found) return { exists: false, changed: false };
    const r = this.db
      .prepare("INSERT OR IGNORE INTO reel_seen (media_id, seen_at) VALUES (?, ?)")
      .run(mediaId, new Date().toISOString());
    return { exists: true, changed: Number(r.changes) > 0 };
  }

  add(input: {
    postId: string;
    kind: MediaKind;
    file: string;
    mime: string;
    caption: string;
    width?: number | null;
    height?: number | null;
    durationMs?: number | null;
    cardId?: string | null;
    cardUrl?: string | null;
  }): Media {
    const id = newId();
    const now = new Date().toISOString();
    let cardId = input.cardId?.trim() || null;
    let cardUrl = input.cardUrl?.trim() || null;
    if (cardId && !cardUrl) cardUrl = defaultCardUrl(cardId);
    if (!cardUrl) cardUrl = defaultPostUrl(input.postId);
    this.db
      .prepare(
        `INSERT INTO media (id, post_id, kind, file, mime, caption, width, height, duration_ms, card_id, card_url, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        input.postId,
        input.kind,
        input.file,
        input.mime,
        input.caption,
        input.width ?? null,
        input.height ?? null,
        input.durationMs ?? null,
        cardId,
        cardUrl,
        now,
      );
    return this.toMedia(this.db.prepare("SELECT * FROM media WHERE id = ?").get(id) as Row).media;
  }

  writeFile(id: string, ext: string, bytes: Buffer): string {
    const safeExt = (ext || ".mp4").replace(/[^a-z0-9.]/gi, "").slice(0, 8) || ".mp4";
    if (!safeExt.startsWith(".")) {
      /* keep */
    }
    const file = `${id}${safeExt.startsWith(".") ? safeExt : `.${safeExt}`}`;
    const path = join(this.dir, file);
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(path, bytes);
    return file;
  }

  private toMedia(r: Row): { media: Media; file: string; mime: string; postId: string } {
    const id = String(r.id);
    return {
      postId: String(r.post_id),
      file: String(r.file),
      mime: String(r.mime),
      media: {
        id,
        kind: r.kind as MediaKind,
        url: `/api/media/${id}`,
        caption: String(r.caption ?? ""),
        width: r.width == null ? null : Number(r.width),
        height: r.height == null ? null : Number(r.height),
        durationMs: r.duration_ms == null ? null : Number(r.duration_ms),
        cardId: (r.card_id as string | null) ?? null,
        cardUrl: (r.card_url as string | null) ?? null,
      },
    };
  }
}

export function attachMediaToPost(store: MediaStore, post: FeedPost): FeedPost {
  return store.attach(post);
}
