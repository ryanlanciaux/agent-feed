import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { agentsConfigPath } from "../dispatcher/config.ts";
import type { FeedEvent } from "../src/shared/api.ts";
import { parseAgentsConfig, AgentsConfigError } from "../src/shared/agents.ts";
import {
  addAgent,
  applyConfig,
  attachAgentsWatch,
  buildRoster,
  loadAgentsConfig,
  patchAgent,
  removeAgent,
} from "./agents-http.ts";
import { FeedDb, HttpError, type AuthorPatch } from "./db.ts";
import { Memory } from "./memory.ts";
import { handleMemoryRequest, startMemoryJobs } from "./memory-http.ts";
import { MediaStore, defaultCardUrl, defaultPostUrl } from "./media.ts";
import { resolve } from "node:path";

export interface FeedApp {
  readonly server: Server;
  readonly db: FeedDb;
  readonly memory: Memory;
  emit(event: FeedEvent): void;
  close(): Promise<void>;
}

const KEEPALIVE_MS = 15_000;
const MAX_BODY = 1_000_000;

function send(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(body);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, "body too large");
    chunks.push(c as Buffer);
  }
  if (!size) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error();
    return v as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "invalid JSON body");
  }
}

export function createFeedApp(opts: { dbPath: string; keepaliveMs?: number; agentsPath?: string; memoryJobs?: boolean; mediaDir?: string }): FeedApp {
  const db = new FeedDb(opts.dbPath);
  const memory = new Memory(db.db);
  const mediaDir = opts.mediaDir ?? resolve(opts.dbPath === ":memory:" ? "./data/media" : resolve(opts.dbPath, "../media"));
  const media = new MediaStore(db.db, mediaDir);
  const clients = new Set<ServerResponse>();
  const agentsPath = opts.agentsPath ?? agentsConfigPath();
  const jobsOn = opts.memoryJobs ?? !process.env.NODE_TEST_CONTEXT;
  const memoryJobs = jobsOn ? startMemoryJobs(memory, { agentsPath }) : { close() {} };


  const decoratePost = <T extends { id: string }>(post: T) => media.attach(post);
  const decoratePosts = <T extends { id: string }>(posts: ReadonlyArray<T>) => media.attachAll(posts);
  const decorateThread = <T extends { ancestors: ReadonlyArray<{ id: string }>; node: { post: { id: string }; replies: ReadonlyArray<unknown> } }>(thread: T) => {
    const walk = (node: { post: { id: string }; replies: ReadonlyArray<unknown> }): typeof node => ({
      post: media.attach(node.post),
      replies: (node.replies as Array<{ post: { id: string }; replies: ReadonlyArray<unknown> }>).map(walk),
    });
    return { ancestors: media.attachAll(thread.ancestors), node: walk(thread.node) };
  };

  const emit = (event: FeedEvent): void => {
    const line = `data: ${JSON.stringify(event)}\n\n`;
    for (const c of clients) c.write(line);
  };

  const sendRoster = async (res: ServerResponse, status = 200): Promise<void> => {
    try {
      const roster = await buildRoster(loadAgentsConfig(agentsPath));
      send(res, status, roster);
    } catch (e) {
      if (e instanceof AgentsConfigError) throw new HttpError(400, e.message);
      throw e;
    }
  };

  const commitConfig = (config: ReturnType<typeof parseAgentsConfig>, res: ServerResponse, status = 200): Promise<void> => {
    applyConfig(db, config, agentsPath);
    emit({ type: "agents.updated" });
    return sendRoster(res, status);
  };

  const agentsWatch = attachAgentsWatch(agentsPath, db, () => emit({ type: "agents.updated" }));

  const keepalive = setInterval(() => {
    for (const c of clients) c.write(": keepalive\n\n");
  }, opts.keepaliveMs ?? KEEPALIVE_MS);
  keepalive.unref();

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = req.method ?? "GET";
    let m: RegExpMatchArray | null;

    if (path === "/api/health") return send(res, 200, { ok: true });

    if (path === "/api/events" && method === "GET") {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      res.write("retry: 3000\n: connected\n\n");
      clients.add(res);
      const drop = () => clients.delete(res);
      req.on("close", drop);
      res.on("error", drop);
      return;
    }

    if (path === "/api/feed" && method === "GET") {
      const before = url.searchParams.get("before");
      const limit = Number(url.searchParams.get("limit") ?? 50);
      return send(res, 200, { posts: decoratePosts(db.feed(before, limit)) });
    }

    if (path === "/api/posts" && method === "POST") {
      const b = await readJson(req);
      if (b.parentId != null && typeof b.parentId !== "string") throw new HttpError(400, "invalid parentId");
      if (b.as != null && typeof b.as !== "string") throw new HttpError(400, "invalid as");
      const r = db.createPost({
        body: typeof b.body === "string" ? b.body : "",
        parentId: (b.parentId as string | null | undefined) ?? null,
        ...(typeof b.as === "string" && b.as ? { as: b.as } : {}),
        final: b.final === true,
      });
      memory.indexPost(r.post.id, r.post.body);
      if (r.createdAuthor) emit({ type: "author.updated", author: r.createdAuthor });
      emit({ type: "post.created", post: r.post });
      if (r.notification) emit({ type: "notification.created", notification: r.notification, unread: db.unread() });
      return send(res, 201, { post: decoratePost(r.post) });
    }

    if ((m = path.match(/^\/api\/posts\/([A-Za-z0-9_-]+)$/)) && method === "GET") {
      const t = db.thread(m[1]!);
      if (!t) throw new HttpError(404, "post not found");
      return send(res, 200, decorateThread(t));
    }

    if (path === "/api/notifications" && method === "GET") {
      const notifications = db.notifications().map((n) => ({ ...n, post: decoratePost(n.post) }));
      return send(res, 200, { notifications, unread: db.unread() });
    }

    if (path === "/api/notifications/read" && method === "POST") {
      const b = await readJson(req);
      if (b.ids !== undefined && !Array.isArray(b.ids)) throw new HttpError(400, "ids must be an array");
      const unread = db.markRead(b.ids as string[] | undefined);
      emit({ type: "notifications.read", unread });
      return send(res, 200, { unread });
    }

    if (path === "/api/authors" && method === "GET") return send(res, 200, { authors: db.authors() });

    if ((m = path.match(/^\/api\/authors\/@?([A-Za-z0-9_-]+)$/))) {
      const handle = m[1]!.toLowerCase();
      if (method === "GET") {
        const p = db.profile(handle);
        if (!p) throw new HttpError(404, "author not found");
        return send(res, 200, { author: p.author, posts: decoratePosts(p.posts) });
      }
      if (method === "PATCH") {
        const b = (await readJson(req)) as AuthorPatch;
        const { author } = db.patchAuthor(handle, b);
        emit({ type: "author.updated", author });
        return send(res, 200, { author });
      }
    }


    if (await handleMemoryRequest(memory, method, path, url, req, readJson, send, res)) return;

    if (path === "/api/agents" && method === "GET") return sendRoster(res);

    if (path === "/api/agents" && method === "PUT") {
      const body = await readJson(req);
      try {
        return await commitConfig(parseAgentsConfig(body), res);
      } catch (e) {
        if (e instanceof AgentsConfigError) throw new HttpError(400, e.message);
        throw e;
      }
    }

    if (path === "/api/agents" && method === "POST") {
      const body = await readJson(req);
      try {
        return await commitConfig(addAgent(loadAgentsConfig(agentsPath), body), res, 201);
      } catch (e) {
        if (e instanceof AgentsConfigError) throw new HttpError(400, e.message);
        throw e;
      }
    }

    if ((m = path.match(/^\/api\/agents\/@?([A-Za-z0-9_-]+)$/))) {
      const handle = m[1]!.toLowerCase();
      if (method === "PATCH") {
        const body = await readJson(req);
        try {
          return await commitConfig(patchAgent(loadAgentsConfig(agentsPath), handle, body), res);
        } catch (e) {
          if (e instanceof AgentsConfigError) throw new HttpError(400, e.message);
          throw e;
        }
      }
      if (method === "DELETE") {
        try {
          return await commitConfig(removeAgent(loadAgentsConfig(agentsPath), handle), res);
        } catch (e) {
          if (e instanceof AgentsConfigError) throw new HttpError(400, e.message);
          throw e;
        }
      }
    }

    if (path === "/api/reels" && method === "GET") {
      const limit = Number(url.searchParams.get("limit") ?? 200);
      const rows = media.reels(limit);
      const reels = [];
      for (const r of rows) {
        const post = db.postById(r.postId);
        if (post) reels.push({ post: decoratePost(post), media: r.media, seen: r.seen });
      }
      return send(res, 200, { reels });
    }

    const seenMatch = path.match(/^\/api\/reels\/([A-Za-z0-9_-]+)\/seen$/);
    if (seenMatch && method === "POST") {
      const mediaId = seenMatch[1]!;
      const result = media.markSeen(mediaId);
      if (!result.exists) throw new HttpError(404, "reel not found");
      if (result.changed) emit({ type: "reel.seen", mediaId });
      return send(res, 200, { mediaId, seen: true });
    }

    if (path === "/api/reels" && method === "POST") {
      const parentId = url.searchParams.get("parent") ?? url.searchParams.get("parentId");
      const caption = (url.searchParams.get("caption") ?? "").trim();
      const as = url.searchParams.get("as") || undefined;
      const cardId = url.searchParams.get("card") || url.searchParams.get("cardId") || null;
      const cardUrl = url.searchParams.get("cardUrl") || url.searchParams.get("card-url") || (cardId ? defaultCardUrl(cardId) : null);
      const final = url.searchParams.get("final") === "1" || url.searchParams.get("final") === "true";
      if (!parentId) throw new HttpError(400, "parent is required");
      if (!caption) throw new HttpError(400, "caption is required");
      const chunks: Buffer[] = [];
      let size = 0;
      const max = 40_000_000;
      for await (const c of req) {
        size += (c as Buffer).length;
        if (size > max) throw new HttpError(413, "reel too large (40 MB max)");
        chunks.push(c as Buffer);
      }
      if (!size) throw new HttpError(400, "video body is empty");
      const bytes = Buffer.concat(chunks);
      const mime = (req.headers["content-type"] ?? "video/mp4").split(";")[0]!.trim() || "video/mp4";
      if (!mime.startsWith("video/")) throw new HttpError(400, "content-type must be a video");
      const created = db.createPost({ body: caption, parentId, ...(as ? { as } : {}), final });
      memory.indexPost(created.post.id, created.post.body);
      const reelId = created.post.id;
      const ext = mime.includes("webm") ? ".webm" : ".mp4";
      const file = media.writeFile(reelId, ext, bytes);
      const width = Number(url.searchParams.get("width") ?? 0) || null;
      const height = Number(url.searchParams.get("height") ?? 0) || null;
      const durationMs = Number(url.searchParams.get("durationMs") ?? 0) || null;
      media.add({
        postId: created.post.id,
        kind: "reel",
        file,
        mime,
        caption,
        width,
        height,
        durationMs,
        cardId,
        cardUrl: cardUrl ?? defaultPostUrl(created.post.id),
      });
      const post = decoratePost(created.post);
      if (created.createdAuthor) emit({ type: "author.updated", author: created.createdAuthor });
      emit({ type: "post.created", post });
      if (created.notification) emit({ type: "notification.created", notification: { ...created.notification, post }, unread: db.unread() });
      return send(res, 201, { post });
    }

    const mm = path.match(/^\/api\/media\/([A-Za-z0-9_-]+)$/);
    if (mm && method === "GET") {
      const found = media.get(mm[1]!);
      if (!found) throw new HttpError(404, "media not found");
      const fs = await import("node:fs");
      const buf = fs.readFileSync(found.file);
      res.writeHead(200, {
        "content-type": found.mime,
        "content-length": buf.length,
        "cache-control": "public, max-age=86400",
      });
      res.end(buf);
      return;
    }

    throw new HttpError(404, "not found");
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error("[api]", e);
      if (!res.headersSent) send(res, status, { error: e instanceof Error ? e.message : String(e) });
      else res.end();
    });
  });

  return {
    server,
    db,
    memory,
    emit,
    close: () =>
      new Promise<void>((resolve) => {
        memoryJobs.close();
        agentsWatch.close();
        clearInterval(keepalive);
        for (const c of clients) c.end();
        clients.clear();
        server.close(() => {
          db.close();
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}
