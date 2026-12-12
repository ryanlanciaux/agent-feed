import { dispatcherStatus } from "../dispatcher/health.ts";
import { poolStatus } from "../dispatcher/pool.ts";
import { BlockStore } from "./blocks.ts";
import { USER_HANDLE } from "../src/shared/api.ts";
import { TodoPatch } from "../src/shared/todos.ts";
import { readAttachments, publish, serveMedia } from "./attachments.ts";
import { hcLs } from "../dispatcher/hc.ts";
import { loadOwned } from "../dispatcher/herdr.ts";
import { listJobs, loadJob, stopJob, steerJob } from "../dispatcher/workers.ts";
import { completion } from "../src/shared/completion.ts";
import { Intelligence } from "./intelligence.ts";
import { synthesize } from "./synthesis.ts";
import { ask } from "./ask.ts";
import { activity, runtimeVersion } from "./activity.ts";
import { Schema } from "effect";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { agentsConfigPath } from "../dispatcher/config.ts";
import type { AgentKind, SessionScope } from "../src/shared/agents.ts";
import type { FeedEvent } from "../src/shared/api.ts";
import { parseAgentsConfig, AgentsConfigError } from "../src/shared/agents.ts";
import { CreateExplainerRequest } from "../src/shared/explainer.ts";
import { CreateRoutineRequest, type RoutineScheduleKind } from "../src/shared/schedule.ts";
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
import { ExplainerStore } from "./explainers.ts";
import { Memory } from "./memory.ts";
import { handleMemoryRequest, startMemoryJobs } from "./memory-http.ts";
import { MediaStore, defaultCardUrl, defaultPostUrl } from "./media.ts";
import { buildModelsCatalog } from "./models.ts";
import { RoutineStore, type PatchRoutineInput } from "./routines.ts";
import { SessionStore } from "./sessions.ts";
import { resolve } from "node:path";

export interface FeedApp {
  readonly server: Server;
  readonly db: FeedDb;
  readonly memory: Memory;
  readonly sessions: SessionStore;
  readonly routines: RoutineStore;
  readonly explainers: ExplainerStore;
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

async function readJsonRaw(req: IncomingMessage): Promise<Record<string, unknown>> {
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

/** Worker identities look like `<owner>~<id>` ('~' is not a valid handle character). A silent worker may read the feed but never write to it. */
export const WORKER_HEADER = "x-feed-worker";
export const isWorkerIdentity = (v: unknown): boolean => typeof v === "string" && v.includes("~");

function workerWriteRefusal(): HttpError {
  return new HttpError(403, "silent workers are read-only: the owner posts the rollup");
}

export function createFeedApp(opts: { dbPath: string; intelligencePath?: string; keepaliveMs?: number; agentsPath?: string; memoryJobs?: boolean; mediaDir?: string }): FeedApp {
  const engine = new Intelligence(opts.intelligencePath);
  const db = new FeedDb(opts.dbPath);
  const memory = new Memory(db.db, engine);
  const blocks = new BlockStore(db.db);
  const sessions = new SessionStore(db.db);
  const routines = new RoutineStore(db.db);
  const explainers = new ExplainerStore(db.db);
  const mediaDir = opts.mediaDir ?? resolve(opts.dbPath === ":memory:" ? "./data/media" : resolve(opts.dbPath, "../media"));
  const media = new MediaStore(db.db, mediaDir);
  const clients = new Set<ServerResponse>();
  const agentsPath = opts.agentsPath ?? agentsConfigPath();
  const jobsOn = opts.memoryJobs ?? !process.env.NODE_TEST_CONTEXT;
  const memoryJobs = jobsOn ? startMemoryJobs(memory, { agentsPath }) : { close() {} };


  const decoratePost = <T extends { id: string }>(post: T) => blocks.attachAll([explainers.attach(media.attach(post))])[0]!;
  const decoratePosts = <T extends { id: string }>(posts: ReadonlyArray<T>) => blocks.attachAll(explainers.attachAll(media.attachAll(posts)));
  const decorateThread = <T extends { ancestors: ReadonlyArray<{ id: string }>; node: { post: { id: string }; replies: ReadonlyArray<unknown> } }>(thread: T) => {
    const walk = (node: { post: { id: string }; replies: ReadonlyArray<unknown> }): typeof node => ({
      post: decoratePost(node.post),
      replies: (node.replies as Array<{ post: { id: string }; replies: ReadonlyArray<unknown> }>).map(walk),
    });
    return { ancestors: decoratePosts(thread.ancestors), node: walk(thread.node) };
  };

  const emit = (event: FeedEvent): void => {
    const line = `data: ${JSON.stringify(event)}\n\n`;
    for (const c of clients) c.write(line);
  };

  const sendRoster = async (res: ServerResponse, status = 200): Promise<void> => {
    try {
      const roster = await buildRoster(loadAgentsConfig(agentsPath), sessions);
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
  // Terminal work can start and finish between posts. Only poll when a UI is connected.
  let terminals = new Map<string, boolean>();
  let checkingTerminals = false;
  async function refreshTerminals() {
    if (checkingTerminals) return;
    const owned = Object.values(loadOwned()).filter(a => a.workspaceId === "hc");
    if (!owned.length) {
      terminals.clear();
      return;
    }
    checkingTerminals = true;
    try {
      const live = await hcLs();
      const next = new Map<string, boolean>();
      for (const agent of owned) {
        const term = live.find(t => t.name === agent.name);
        if (!term || term.status !== null) next.set(agent.name, term?.status === "working");
      }
      if (terminals.size !== next.size || [...next].some(([name, busy]) => terminals.get(name) !== busy)) {
        terminals = next;
        emit({ type: "activity.updated" });
      }
    } catch {
      // Keep the last snapshot if the terminal service is briefly unavailable.
    } finally {
      checkingTerminals = false;
    }
  }
  let version = "";
  const watchActivity = setInterval(() => {
    if (!clients.size) return;
    void refreshTerminals();
    const next = runtimeVersion() + Math.floor(Date.now() / 60_000);
    if (version !== next) emit({ type: "activity.updated" });
    version = next;
  }, 3000);
  watchActivity.unref();

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = req.method ?? "GET";
    const isWrite = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
    // Server-side worker guard: reads stay open, every write from a worker is refused, whatever the CLI in its env says.
    if (isWrite && (req.headers[WORKER_HEADER] !== undefined || isWorkerIdentity(url.searchParams.get("as")) || path.replace(/%7e/gi, "~").includes("~"))) {
      throw workerWriteRefusal();
    }
    const readJson = async (r: IncomingMessage): Promise<Record<string, unknown>> => {
      const b = await readJsonRaw(r);
      if (isWorkerIdentity(b.as)) throw workerWriteRefusal();
      return b;
    };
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

    if (method === "GET" && path === "/api/dispatch/page") {
      const since = url.searchParams.get("since") ?? "";
      if (!Number.isFinite(Date.parse(since))) throw new HttpError(400, "Expected a start date");
      return send(res, 200, decoratePosts(db.dispatchPage(since, url.searchParams.get("after") ?? "")));
    }
    if (method === "GET" && path === "/api/pool") return send(res, 200, {
      ...poolStatus(loadAgentsConfig(agentsPath), listJobs()), dispatcher: dispatcherStatus(),
    });

    if ((m = path.match(/^\/api\/workers\/([a-f0-9]{6})\/(stop|steer)$/)) && method === "POST") {
      if (!req.headers["content-type"]?.startsWith("application/json")) throw new HttpError(415, "JSON required");
      const body = await readJson(req);
      const job = loadJob(m[1]!);
      if (!job?.parentId || job.owner !== body.owner || db.postById(job.parentId)?.rootId !== body.rootId) {
        throw new HttpError(404, "Worker not found in this thread");
      }
      if (job.status !== "running" || !job.pid) throw new HttpError(409, "Worker is no longer running or is still starting");
      if (m[2] === "steer") {
        if (typeof body.note !== "string" || !body.note.trim() || body.note.length > 4000) throw new HttpError(400, "Invalid steering note");
        try { steerJob(job.owner, job.id, body.note); }
        catch { throw new HttpError(409, "Could not queue steering"); }
        emit({ type: "activity.updated" });
        return send(res, 200, { status: "queued" });
      }
      const stopped = stopJob(job.owner, job.id);
      emit({ type: "activity.updated" });
      return send(res, 200, { status: stopped.status });
    }

    if ((m = path.match(/^\/api\/todos\/([a-zA-Z0-9_-]+)\/send$/)) && method === "POST") {
      const { revision, itemId, as } = await readJson(req);
      if (as !== undefined && as !== USER_HANDLE) throw new HttpError(403, "Only the user can send tasks.");
      const list = blocks.todos.get(m[1]!);
      if (revision !== list.revision) throw new HttpError(409, "Review the latest list before sending.");
      const task = list.items.find(item => item.id === itemId);
      if (!task || task.status !== "open") throw new HttpError(400, "Choose an open task.");
      if (!loadAgentsConfig(agentsPath).agents.some(a => a.enabled && a.handle === task.assignee))
        throw new HttpError(400, "Choose an enabled agent in Edit.");
      const body = `/handoff @${task.assignee} Work only on this task: ${task.text}\nUpdate todo ${list.id} item ${task.id} with the feed todo status command. Mark done after verifying, or open if blocked.`;
      const result = db.createPost({ body, parentId: list.postId }, () => {
        blocks.todos.patch(list.id, { revision, itemId: task.id, action: "edit", status: "doing" }, USER_HANDLE);
      });
      memory.indexPost(result.post.id, body);
      emit({ type: "post.created", post: result.post });
      emit({ type: "todos.updated" });
      return send(res, 201, blocks.todos.get(list.id));
    }
    if (path === "/api/saved" && method === "GET") return send(res, 200, blocks.saved());
    if ((m = path.match(/^\/api\/saved\/([a-zA-Z0-9_-]+)$/)) && method === "PUT") {
      const { pinned } = await readJson(req);
      if (typeof pinned !== "boolean") throw new HttpError(400, "Choose pin or unpin.");
      if (!db.postById(m[1]!)) throw new HttpError(404, "Post not found.");
      blocks.pin(m[1]!, pinned);
      emit({ type: "saved.updated" });
      return send(res, 200, { pinned });
    }
    if (path === "/api/todos" && method === "GET") return send(res, 200, blocks.todos.list());
    if ((m = path.match(/^\/api\/todos\/([a-zA-Z0-9_-]+)(\/history)?$/))) {
      const id = m[1]!;
      if (method === "GET") return send(res, 200, m[2] ? blocks.todos.history(id) : blocks.todos.get(id));
      if (method === "PATCH" && !m[2]) {
        const { as = USER_HANDLE, ...input } = await readJson(req);
        if (typeof as !== "string") throw new HttpError(400, "Invalid handle.");
        let patch: TodoPatch;
        try { patch = Schema.decodeUnknownSync(TodoPatch, { onExcessProperty: "error" })(input); }
        catch { throw new HttpError(400, "Invalid list update."); }
        const list = blocks.todos.patch(id, patch, as);
        emit({ type: "todos.updated" });
        return send(res, 200, list);
      }
    }
    if (path === "/api/ask" && method === "POST") {
      if (!req.headers["content-type"]?.startsWith("application/json")) throw new HttpError(415, "JSON required");
      const body = await readJson(req);
      const params = new URLSearchParams();
      for (const key of ["q", "project", "context"]) {
        if (typeof body[key] === "string") params.set(key, body[key]);
      }
      const result = await ask(db, memory, params, blocks);
      if (result.todoIds) return send(res, 200, result);
      return send(res, 200, await synthesize(params.get("q")!, result, engine));
    }

    if (path === "/api/ask" && method === "GET") return send(res, 200, await ask(db, memory, url.searchParams, blocks));

    if (path === "/api/activity" && method === "GET") {
      const rows = activity(db, terminals);
      const roots = new Map(rows.map(r => [r.post.id, r.activity.following]));
      const previous = db.artifactReplies([...roots.keys()], rows.flatMap(r => r.activity.preview ? [r.activity.preview.id] : []));
      for (const post of previous) rows.push({ post, latestId: post.id, activity: {
        status: "Post", following: roots.get(post.rootId) ?? false, count: post.replyCount, owner: null,
        updatedAt: post.createdAt, preview: null, workers: [], steps: [],
      } });
      rows.sort((a, b) => b.latestId.localeCompare(a.latestId));
      const posts = decoratePosts(rows.map(row => row.post));
      const previewBlocks = blocks.forPosts(rows.flatMap(r => r.activity.preview ? [r.activity.preview.id] : []));
      const previews = media.forPosts(rows.flatMap(r => r.activity.preview ? [r.activity.preview.id] : []));
      const done = explainers.forPosts(rows.flatMap(r => r.activity.status === "Completed" && r.activity.preview ? [r.activity.preview.id] : []));
      return send(res, 200, rows.map((row, index) => {
        const { preview, status } = row.activity;
        const content = preview && previewBlocks.get(preview.id);
        const items = preview && previews.get(preview.id);
        if (preview && (items || content)) row.activity = { ...row.activity, preview: { ...preview,
          ...(items ? { media: items } : {}), ...(content ? { blocks: content } : {}) } };
        if (status === "Queued" && (preview ? content : posts[index]?.blocks))
          row.activity = { ...row.activity, status: preview ? "Updated" : "Post" };
        const walkthrough = preview && done.get(preview.id);
        const diff = walkthrough?.sections.filter(section => section.language === "diff");
        if (preview && walkthrough && diff?.length) row.activity = { ...row.activity, preview: {
          ...row.activity.preview!, blocks: [{ type: "markdown", text: walkthrough.summary }, { type: "diff", sections: diff }],
        } };
        if (preview && walkthrough?.kind === "walkthrough") {
          const diagramSvg = walkthrough.steps?.filter(step => step.svg && step.status !== "note").at(-1)?.svg;
          if (diagramSvg) row.activity = { ...row.activity, preview: { ...row.activity.preview!, diagramSvg } };
        }
        if (status === "Completed" && preview && !preview.body.startsWith("Walkthrough · ")) {
          const result = db.postById(preview.id);
          if (result?.final) row.activity = { ...row.activity, completion: completion(result.body, done.get(result.id)) };
        }
        return { ...row, post: posts[index] };
      }));
    }

    if (path === "/api/feed" && method === "GET") {
      const before = url.searchParams.get("before");
      const limit = Number(url.searchParams.get("limit") ?? 50);
      return send(res, 200, { posts: decoratePosts(db.feed(before, limit)) });
    }

    if (path === "/api/posts" && method === "POST") {
      const upload = req.headers["content-type"]?.startsWith("multipart/form-data") ? await readAttachments(req) : null;
      const b = upload?.fields ?? await readJson(req);
      if (isWorkerIdentity(b.as)) throw workerWriteRefusal();
      if (b.parentId != null && typeof b.parentId !== "string") throw new HttpError(400, "invalid parentId");
      if (b.as != null && typeof b.as !== "string") throw new HttpError(400, "invalid as");
      if (b.choices !== undefined && (!Array.isArray(b.choices) || !b.choices.every(c => typeof c === "string")))
        throw new HttpError(400, "Invalid choices.");
      const insert = blocks.prepare(b.blocks, typeof b.body === "string" ? b.body : "",
        typeof b.as === "string" && b.as ? b.as.trim().toLowerCase() : USER_HANDLE, !!upload);
      const r = publish(db, media, {
        body: typeof b.body === "string" ? b.body : "",
        parentId: (b.parentId as string | null | undefined) ?? null,
        ...(typeof b.as === "string" && b.as ? { as: b.as } : {}),
        ...(b.attention === "ask" || b.attention === "failed" ? { attention: b.attention } : {}),
        ...(b.choices ? { choices: b.choices } : {}),
        final: b.final === true,
      }, upload?.attachments ?? [], insert);
      memory.indexPost(r.post.id, r.post.body);
      if (r.createdAuthor) emit({ type: "author.updated", author: r.createdAuthor });
      const post = decoratePost(r.post);
      emit({ type: "post.created", post });
      if (r.notification) emit({ type: "notification.created", notification: { ...r.notification, post }, unread: db.unread() });
      return send(res, 201, { post });
    }

    if ((m = path.match(/^\/api\/posts\/([A-Za-z0-9_-]+)$/)) && method === "GET") {
      const t = db.thread(m[1]!);
      if (!t) throw new HttpError(404, "post not found");
      return send(res, 200, decorateThread(t));
    }

    if (path === "/api/notifications" && method === "GET") {
      const notifications = db.notifications().map((n) => ({ ...n, post: decoratePost(n.post) }));
      return send(res, 200, { notifications, unread: db.unread(), mode: db.notificationMode() });
    }

    if (path === "/api/notifications/preference" && method === "PUT") {
      const body = await readJson(req);
      db.setNotificationMode(String(body.mode));
      emit({ type: "notifications.preference", mode: db.notificationMode() });
      return send(res, 200, { mode: db.notificationMode() });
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


    if (await handleMemoryRequest(memory, method, path, url, req, readJson, send, res, () => emit({ type: "memory.updated" }))) return;

    // --- Sessions API ---
    if (path === "/api/sessions" && method === "GET") {
      const handle = url.searchParams.get("handle") ?? undefined;
      const scopeRaw = url.searchParams.get("scope");
      const scope = scopeRaw === "agent" || scopeRaw === "thread" ? scopeRaw : undefined;
      const limit = Number(url.searchParams.get("limit") ?? 100);
      return send(res, 200, { sessions: sessions.list({ ...(handle ? { handle } : {}), ...(scope ? { scope } : {}), limit }) });
    }

    if (path === "/api/sessions/resolve" && method === "POST") {
      const b = await readJson(req);
      const handle = typeof b.handle === "string" ? b.handle : "";
      const scope = b.scope === "thread" ? "thread" : "agent";
      const scopeKey = typeof b.scopeKey === "string" ? b.scopeKey : "main";
      const provider = (typeof b.provider === "string" ? b.provider : "claude") as AgentKind;
      const model = typeof b.model === "string" ? b.model : "";
      const turnLimit = typeof b.turnLimit === "number" ? b.turnLimit : 16;
      const detail = sessions.resolve({ handle, scope: scope as SessionScope, scopeKey, provider, model, turnLimit });
      return send(res, 200, detail);
    }

    if ((m = path.match(/^\/api\/sessions\/handle\/@?([A-Za-z0-9_-]+)\/reset$/)) && method === "POST") {
      const resetCount = sessions.resetHandle(m[1]!);
      emit({ type: "sessions.updated" });
      return send(res, 200, { handle: m[1]!.toLowerCase(), resetCount });
    }

    if ((m = path.match(/^\/api\/sessions\/([A-Za-z0-9_-]+)\/reset$/)) && method === "POST") {
      const session = sessions.reset(m[1]!);
      emit({ type: "sessions.updated" });
      return send(res, 200, { session });
    }

    if ((m = path.match(/^\/api\/sessions\/([A-Za-z0-9_-]+)$/))) {
      const id = m[1]!;
      if (method === "GET") {
        const detail = sessions.detail(id, Number(url.searchParams.get("turns") ?? 20));
        if (!detail) throw new HttpError(404, "session not found");
        return send(res, 200, detail);
      }
      if (method === "PATCH") {
        const b = await readJson(req);
        const detail = sessions.update(id, {
          ...(b.externalSessionId !== undefined ? { externalSessionId: b.externalSessionId as string | null } : {}),
          ...(typeof b.summary === "string" ? { summary: b.summary } : {}),
          ...(b.lastPostId !== undefined ? { lastPostId: b.lastPostId as string | null } : {}),
          ...(typeof b.provider === "string" ? { provider: b.provider as AgentKind } : {}),
          ...(typeof b.model === "string" ? { model: b.model } : {}),
          ...(Array.isArray(b.turns)
            ? { turns: b.turns as Array<{ role: "user" | "assistant" | "system"; content: string; postId?: string | null }> }
            : {}),
        });
        emit({ type: "sessions.updated" });
        return send(res, 200, detail);
      }
    }

    // --- Routines API ---
    if (path === "/api/routines" && method === "GET") {
      return send(res, 200, { routines: routines.list() });
    }

    if (path === "/api/routines/due" && method === "GET") {
      return send(res, 200, { routines: routines.due() });
    }

    if (path === "/api/routines/watchers" && method === "GET") {
      return send(res, 200, { routines: routines.gitWatchers() });
    }

    if (path === "/api/routines" && method === "POST") {
      const b = await readJson(req);
      let parsed: CreateRoutineRequest;
      try {
        parsed = Schema.decodeUnknownSync(CreateRoutineRequest)(b);
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "invalid routine body");
      }
      const routine = routines.create(parsed);
      emit({ type: "routines.updated" });
      return send(res, 201, { routine });
    }

    if ((m = path.match(/^\/api\/routines\/([A-Za-z0-9_-]+)\/run$/)) && method === "POST") {
      const routine = routines.get(m[1]!);
      if (!routine) throw new HttpError(404, "routine not found");
      emit({ type: "routine.trigger", routineId: routine.id });
      return send(res, 202, { routine, triggered: true });
    }

    if ((m = path.match(/^\/api\/routines\/([A-Za-z0-9_-]+)\/runs$/))) {
      const id = m[1]!;
      if (method === "GET") {
        if (!routines.get(id)) throw new HttpError(404, "routine not found");
        return send(res, 200, { runs: routines.runs(id) });
      }
      if (method === "POST") {
        const b = await readJson(req);
        if (b.action === "finish" && typeof b.runId === "string") {
          const routine = routines.markRunFinished(id, b.runId, {
            ok: b.ok !== false,
            postId: typeof b.postId === "string" ? b.postId : null,
            summary: typeof b.summary === "string" ? b.summary : "",
            error: typeof b.error === "string" ? b.error : null,
            ...(typeof b.gitHead === "string" ? { gitHead: b.gitHead } : {}),
          });
          emit({ type: "routines.updated" });
          return send(res, 200, { routine });
        }
        if (b.action === "gitHead" && typeof b.gitHead === "string") {
          routines.setGitHead(id, b.gitHead);
          return send(res, 200, { ok: true });
        }
        const run = routines.markRunStarted(id);
        emit({ type: "routines.updated" });
        return send(res, 201, { run });
      }
    }

    if ((m = path.match(/^\/api\/routines\/([A-Za-z0-9_-]+)$/))) {
      const id = m[1]!;
      if (method === "GET") {
        const routine = routines.get(id);
        if (!routine) throw new HttpError(404, "routine not found");
        return send(res, 200, { routine, runs: routines.runs(id) });
      }
      if (method === "PATCH") {
        const b = await readJson(req);
        const patch: PatchRoutineInput = {};
        if (typeof b.name === "string") patch.name = b.name;
        if (typeof b.agentHandle === "string") patch.agentHandle = b.agentHandle;
        if (typeof b.prompt === "string") patch.prompt = b.prompt;
        if (typeof b.scheduleKind === "string") patch.scheduleKind = b.scheduleKind as RoutineScheduleKind;
        if (typeof b.scheduleExpr === "string") patch.scheduleExpr = b.scheduleExpr;
        if (b.cwd === null || typeof b.cwd === "string") patch.cwd = b.cwd;
        if (typeof b.enabled === "boolean") patch.enabled = b.enabled;
        const routine = routines.patch(id, patch);
        emit({ type: "routines.updated" });
        return send(res, 200, { routine });
      }
      if (method === "DELETE") {
        routines.remove(id);
        emit({ type: "routines.updated" });
        return send(res, 200, { deleted: id });
      }
    }

    // --- Explainers API ---
    if (path === "/api/walkthroughs" && method === "GET") return send(res, 200, explainers.walkthroughs());

    if ((m = path.match(/^\/api\/walkthroughs\/([A-Za-z0-9_-]+)\/seen$/)) && method === "POST") {
      const changed = explainers.markViewed(m[1]!);
      if (changed === null) throw new HttpError(404, "walkthrough not found");
      if (changed) emit({ type: "activity.updated" });
      return send(res, 200, { seen: true });
    }

    if (path === "/api/explainers" && method === "POST") {
      const b = await readJson(req);
      let parsed: CreateExplainerRequest;
      try {
        parsed = Schema.decodeUnknownSync(CreateExplainerRequest)(b);
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "invalid explainer body");
      }
      if (parsed.postId) {
        const existing = db.postById(parsed.postId);
        if (!existing) throw new HttpError(404, `post not found: ${parsed.postId}`);
        const explainer = explainers.add({
          postId: existing.id,
          title: parsed.title,
          summary: parsed.summary,
          ...(parsed.kind ? { kind: parsed.kind } : {}),
          ...(parsed.sections ? { sections: parsed.sections } : {}),
          ...(parsed.steps ? { steps: parsed.steps } : {}),
          ...(parsed.stats ? { stats: parsed.stats } : {}),
          ...(parsed.diagram ? { diagram: parsed.diagram } : {}),
        });
        const post = decoratePost(existing);
        emit({ type: "activity.updated" });
        emit({ type: "saved.updated" });
        return send(res, 201, { post, explainer });
      }
      const postBody = (parsed.body ?? `${parsed.title}\n\n${parsed.summary}`).trim();
      const created = db.createPost({
        body: postBody,
        parentId: parsed.parentId ?? null,
        ...(parsed.as ? { as: parsed.as } : {}),
        final: parsed.final === true,
      });
      memory.indexPost(created.post.id, `${created.post.body}\n${parsed.title}\n${parsed.summary}`);
      const explainer = explainers.add({
        postId: created.post.id,
        title: parsed.title,
        summary: parsed.summary,
        ...(parsed.kind ? { kind: parsed.kind } : {}),
        ...(parsed.sections ? { sections: parsed.sections } : {}),
        ...(parsed.steps ? { steps: parsed.steps } : {}),
        ...(parsed.stats ? { stats: parsed.stats } : {}),
        ...(parsed.diagram ? { diagram: parsed.diagram } : {}),
      });
      const post = decoratePost(created.post);
      if (created.createdAuthor) emit({ type: "author.updated", author: created.createdAuthor });
      emit({ type: "post.created", post });
      if (created.notification) emit({ type: "notification.created", notification: { ...created.notification, post }, unread: db.unread() });
      return send(res, 201, { post, explainer });
    }

    if ((m = path.match(/^\/api\/explainers\/([A-Za-z0-9_-]+)$/)) && method === "GET") {
      const explainer = explainers.get(m[1]!);
      if (!explainer) throw new HttpError(404, "explainer not found");
      return send(res, 200, { explainer });
    }

    if (path === "/api/agents/config" && method === "GET") return send(res, 200, loadAgentsConfig(agentsPath));
    if (path === "/api/agents" && method === "GET") return sendRoster(res);

    if (path === "/api/models" && method === "GET") {
      return send(res, 200, await buildModelsCatalog());
    }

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
    if (mm && (method === "GET" || method === "HEAD")) {
      const found = media.get(mm[1]!);
      if (!found) throw new HttpError(404, "media not found");
      serveMedia(req, res, found.file, found.mime);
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
    sessions,
    routines,
    explainers,
    emit,
    close: () =>
      new Promise<void>((resolve) => {
        memoryJobs.close();
        agentsWatch.close();
        clearInterval(keepalive);
        clearInterval(watchActivity);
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
