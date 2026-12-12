import type { TodoList, TodoPatch } from "../src/shared/todos.ts";
import type { BlockInput } from "../src/shared/blocks.ts";
import { openAsBlob } from "node:fs";
import type { FeedEvent, Notification, Thread, ThreadNode } from "../src/shared/api.ts";
import type { AgentKind, SessionScope } from "../src/shared/agents.ts";
import type { CreateExplainerRequest, Explainer } from "../src/shared/explainer.ts";
import type { CreateRoutineRequest, Routine, RoutineRun } from "../src/shared/schedule.ts";
import type { AgentNote, AgentSession, SessionDetail } from "../src/shared/sessions.ts";
import type { FeedAuthor, FeedPost, AuthorPatch } from "../server/db.ts";
import type { EntityView, ProjectCatalogEntry, RecallHit, RememberRequest } from "../src/shared/ontology.ts";

export type { FeedAuthor, FeedPost };

export const DEFAULT_FEED_URL = "http://127.0.0.1:5361";

/** A silent worker (FEED_WORKER set, or a `<owner>~<id>` identity) tells the server who it is; the server refuses its writes. */
export function workerHeaders(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const worker = env.FEED_WORKER || (env.FEED_AS?.includes("~") ? env.FEED_AS : "");
  return worker ? { "x-feed-worker": env.FEED_AS ?? worker } : {};
}

export class FeedClient {
  readonly base: string;
  constructor(base: string = process.env.FEED_URL ?? (process.env.FEED_API_PORT ? `http://127.0.0.1:${process.env.FEED_API_PORT}` : DEFAULT_FEED_URL)) {
    this.base = base.replace(/\/+$/, "");
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const multipart = body instanceof FormData;
    const headers: Record<string, string> = {
      ...(body !== undefined && !multipart ? { "content-type": "application/json" } : {}),
      ...workerHeaders(),
    };
    const r = await fetch(this.base + path, { method, headers, ...(body !== undefined ? { body: multipart ? body : JSON.stringify(body) } : {}) });
    const text = await r.text();
    let data: unknown;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { error: text };
    }
    if (!r.ok) throw new Error(`${method} ${path} -> ${r.status}: ${(data as { error?: string }).error ?? text}`);
    return data as T;
  }

  todos(): Promise<TodoList[]> { return this.call("GET", "/api/todos"); }
  todo(id: string): Promise<TodoList> { return this.call("GET", "/api/todos/" + encodeURIComponent(id)); }
  patchTodo(id: string, patch: TodoPatch, as: string): Promise<TodoList> {
    return this.call("PATCH", "/api/todos/" + encodeURIComponent(id), { ...patch, as });
  }
  async createPost(body: string, opts: { parentId?: string | null; as?: string; attention?: "ask" | "failed"; final?: boolean; choices?: readonly string[] } = {}, files: readonly string[] = [], blocks?: readonly BlockInput[]): Promise<FeedPost> {
    if (files.length) {
      const form = new FormData();
      form.set("body", body);
      if (blocks) form.set("blocks", JSON.stringify(blocks));
      for (const [key, value] of Object.entries(opts)) {
        if (Array.isArray(value)) for (const item of value) form.append(key, item);
        else if (value != null) form.set(key, String(value));
      }
      for (const path of files) form.append("media", await openAsBlob(path), "attachment");
      return (await this.call<{ post: FeedPost }>("POST", "/api/posts", form)).post;
    }
    return this.call<{ post: FeedPost }>("POST", "/api/posts", { body, ...opts, blocks }).then((r) => r.post);
  }
  thread(id: string): Promise<Thread & { node: ThreadNode & { post: FeedPost } }> {
    return this.call("GET", `/api/posts/${encodeURIComponent(id)}`);
  }
  feed(limit = 20): Promise<FeedPost[]> {
    return this.call<{ posts: FeedPost[] }>("GET", `/api/feed?limit=${limit}`).then((r) => r.posts);
  }
  authors(): Promise<FeedAuthor[]> {
    return this.call<{ authors: FeedAuthor[] }>("GET", "/api/authors").then((r) => r.authors);
  }
  dispatchPage(since: string, after: string): Promise<FeedPost[]> {
    return this.call("GET", "/api/dispatch/page?" + new URLSearchParams({ since, after }));
  }
  profile(handle: string): Promise<{ author: FeedAuthor; posts: FeedPost[] } | null> {
    return this.call<{ author: FeedAuthor; posts: FeedPost[] }>("GET", `/api/authors/${encodeURIComponent(handle)}`).catch((e: Error) => {
      if (e.message.includes("-> 404")) return null;
      throw e;
    });
  }
  patchAuthor(handle: string, patch: AuthorPatch): Promise<FeedAuthor> {
    return this.call<{ author: FeedAuthor }>("PATCH", `/api/authors/${encodeURIComponent(handle)}`, patch).then((r) => r.author);
  }
  notifications(): Promise<{ notifications: Notification[]; unread: number }> {
    return this.call("GET", "/api/notifications");
  }
  ask(q: string, context = ""): Promise<import("../src/shared/activity.ts").Answer> {
    return this.call("GET", `/api/ask?${new URLSearchParams({ q, context })}`);
  }
  recall(q: string, n = 8): Promise<{ query: string; hits: RecallHit[] }> {
    return this.call("GET", `/api/recall?q=${encodeURIComponent(q)}&n=${n}`);
  }
  catalog(): Promise<ProjectCatalogEntry[]> {
    return this.call<{ catalog: import("../src/shared/ontology.ts").ProjectCatalogEntry[] }>("GET", "/api/memory/catalog").then((r) => r.catalog);
  }
  remember(body: RememberRequest): Promise<EntityView> {
    return this.call<{ entity: import("../src/shared/ontology.ts").EntityView }>("POST", "/api/remember", body).then((r) => r.entity);
  }
  entity(name: string): Promise<EntityView> {
    return this.call<{ entity: import("../src/shared/ontology.ts").EntityView }>("GET", `/api/entities/${encodeURIComponent(name)}`).then((r) => r.entity);
  }
  notes(): Promise<AgentNote[]> {
    return this.call<{ notes: AgentNote[] }>("GET", "/api/memory/notes").then((r) => r.notes);
  }
  note(handle: string): Promise<AgentNote> {
    return this.call<{ note: AgentNote }>("GET", `/api/memory/notes/${encodeURIComponent(handle)}`).then((r) => r.note);
  }
  setNote(handle: string, notes: string): Promise<AgentNote> {
    return this.call<{ note: AgentNote }>("PUT", `/api/memory/notes/${encodeURIComponent(handle)}`, { notes }).then((r) => r.note);
  }
  appendNote(handle: string, append: string): Promise<AgentNote> {
    return this.call<{ note: AgentNote }>("PATCH", `/api/memory/notes/${encodeURIComponent(handle)}`, { append }).then((r) => r.note);
  }
  sessions(opts: { handle?: string; scope?: SessionScope } = {}): Promise<AgentSession[]> {
    const q = new URLSearchParams();
    if (opts.handle) q.set("handle", opts.handle);
    if (opts.scope) q.set("scope", opts.scope);
    const qs = q.toString();
    return this.call<{ sessions: AgentSession[] }>("GET", `/api/sessions${qs ? `?${qs}` : ""}`).then((r) => r.sessions);
  }
  resolveSession(input: { handle: string; scope: SessionScope; scopeKey: string; provider: AgentKind; model: string; turnLimit?: number }): Promise<SessionDetail> {
    return this.call<SessionDetail>("POST", "/api/sessions/resolve", input);
  }
  updateSession(
    id: string,
    patch: {
      externalSessionId?: string | null;
      summary?: string;
      lastPostId?: string | null;
      provider?: AgentKind;
      model?: string;
      turns?: ReadonlyArray<{ role: "user" | "assistant" | "system"; content: string; postId?: string | null }>;
    },
  ): Promise<SessionDetail> {
    return this.call<SessionDetail>("PATCH", `/api/sessions/${encodeURIComponent(id)}`, patch);
  }
  resetSession(id: string): Promise<AgentSession> {
    return this.call<{ session: AgentSession }>("POST", `/api/sessions/${encodeURIComponent(id)}/reset`).then((r) => r.session);
  }
  resetHandleSessions(handle: string): Promise<{ handle: string; resetCount: number }> {
    return this.call("POST", `/api/sessions/handle/${encodeURIComponent(handle)}/reset`);
  }
  routines(): Promise<Routine[]> {
    return this.call<{ routines: Routine[] }>("GET", "/api/routines").then((r) => r.routines);
  }
  dueRoutines(): Promise<Routine[]> {
    return this.call<{ routines: Routine[] }>("GET", "/api/routines/due").then((r) => r.routines);
  }
  gitWatcherRoutines(): Promise<Array<Routine & { lastGitHead: string | null }>> {
    return this.call<{ routines: Array<Routine & { lastGitHead: string | null }> }>("GET", "/api/routines/watchers").then((r) => r.routines);
  }
  routine(id: string): Promise<{ routine: Routine; runs: RoutineRun[] }> {
    return this.call("GET", `/api/routines/${encodeURIComponent(id)}`);
  }
  createRoutine(body: CreateRoutineRequest): Promise<Routine> {
    return this.call<{ routine: Routine }>("POST", "/api/routines", body).then((r) => r.routine);
  }
  patchRoutine(id: string, patch: Record<string, unknown>): Promise<Routine> {
    return this.call<{ routine: Routine }>("PATCH", `/api/routines/${encodeURIComponent(id)}`, patch).then((r) => r.routine);
  }
  deleteRoutine(id: string): Promise<void> {
    return this.call("DELETE", `/api/routines/${encodeURIComponent(id)}`).then(() => undefined);
  }
  triggerRoutine(id: string): Promise<{ routine: Routine; triggered: boolean }> {
    return this.call("POST", `/api/routines/${encodeURIComponent(id)}/run`);
  }
  startRoutineRun(id: string): Promise<RoutineRun> {
    return this.call<{ run: RoutineRun }>("POST", `/api/routines/${encodeURIComponent(id)}/runs`, {}).then((r) => r.run);
  }
  finishRoutineRun(
    id: string,
    runId: string,
    outcome: { ok: boolean; postId?: string | null; summary?: string; error?: string | null; gitHead?: string },
  ): Promise<Routine> {
    return this.call<{ routine: Routine }>("POST", `/api/routines/${encodeURIComponent(id)}/runs`, { action: "finish", runId, ...outcome }).then((r) => r.routine);
  }
  setRoutineGitHead(id: string, gitHead: string): Promise<void> {
    return this.call("POST", `/api/routines/${encodeURIComponent(id)}/runs`, { action: "gitHead", gitHead }).then(() => undefined);
  }
  createExplainer(body: CreateExplainerRequest): Promise<{ post: FeedPost; explainer: Explainer }> {
    return this.call("POST", "/api/explainers", body);
  }

  /** Streams FeedEvents until the signal aborts or the connection drops (then resolves). */
  async subscribe(onEvent: (e: FeedEvent) => void, signal: AbortSignal, onOpen?: () => void): Promise<void> {
    const stale = new AbortController();
    const onAbort = () => stale.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => stale.abort(), 45_000);
    };
    try {
      arm();
      const r = await fetch(this.base + "/api/events", { signal: stale.signal, headers: { accept: "text/event-stream" } });
      if (!r.ok || !r.body) throw new Error(`events -> ${r.status}`);
      onOpen?.();
      await this.read(r.body as unknown as AsyncIterable<Uint8Array>, onEvent, arm);
    } catch (e) {
      if (!stale.signal.aborted || signal.aborted) throw e;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  }

  private async read(body: AsyncIterable<Uint8Array>, onEvent: (e: FeedEvent) => void, onChunk: () => void): Promise<void> {
    const dec = new TextDecoder();
    let buf = "";
    for await (const chunk of body) {
      onChunk();
      buf += dec.decode(chunk, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = block
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trimStart())
          .join("\n");
        if (data) {
          try {
            onEvent(JSON.parse(data) as FeedEvent);
          } catch (e) {
            console.error("[feed] bad event", e);
          }
        }
      }
    }
  }
}

function ts(iso: string): string {
  return iso.replace("T", " ").slice(0, 16);
}

function fmtPost(p: FeedPost, indent: string, mark: boolean): string {
  const head = `${indent}${mark ? "▶ " : ""}[${p.id}] @${p.author.handle}${p.author.kind === "agent" ? " (agent)" : ""} · ${ts(p.createdAt)}${p.final ? " · final" : ""}`;
  const body = p.body
    .split("\n")
    .map((l) => `${indent}  ${l}`)
    .join("\n");
  const refs = p.blocks?.flatMap(b => b.type === "todo" ? [b.id] : []) ?? [];
  return `${head}\n${body}` + (refs.length ? "\nLive todo list IDs: " + refs.join(", ") : "");
}

/** Readable indented text of a thread, for agents. `focus` gets a ▶ marker. */
export function formatThread(t: Thread, focus?: string): string {
  const out: string[] = [];
  if (t.ancestors.length) {
    out.push("— context (oldest first) —");
    for (const a of t.ancestors) out.push(fmtPost(a as FeedPost, "", a.id === focus));
    out.push("— post —");
  }
  const walk = (n: ThreadNode, depth: number) => {
    out.push(fmtPost(n.post as FeedPost, "    ".repeat(depth), n.post.id === focus));
    for (const r of n.replies) walk(r, depth + 1);
  };
  walk(t.node, 0);
  return out.join("\n");
}

export function formatPostLine(p: FeedPost): string {
  const first = p.body.split("\n")[0]!;
  return `[${p.id}] @${p.author.handle} · ${ts(p.createdAt)} · ${p.replyCount} repl${p.replyCount === 1 ? "y" : "ies"}\n  ${first.length > 200 ? first.slice(0, 200) + "…" : first}`;
}

export const mediaInstructions = "For decisions use reply --ask. When there are concrete alternatives include one --choice per option (2–8 short distinct choices). Free text is always available. When asked for screenshots, images or videos, attach the actual output files to one feed reply by repeating --media per file in display order (e.g. --media shot.png --media demo.mp4). Use PNG/JPEG/WebP/GIF or MP4/WebM, up to 12 files, 40 MB each and 80 MB total. Omit paths and links from the reply text. Only attach requested content you verified. If capture or upload fails, report that clearly.";

export const todoInstructions = `Maintain a live todo list when asked to track work or for a multi-step implementation with several independently verifiable tasks. Use the feed CLI from these instructions:
- todo create <parentPostId> "Title" "First task" "Second task" prints a list with stable IDs. Keep posting final replies normally. Update that same list as work progresses. A list alone is not authorization to start tasks.
- todo list or todo show <listId> reads current items. todo status <listId> <itemId> doing|done|open updates your own or assigned tasks. Mark done only after verification. Use todo add <listId> "text" for your own list.
- To embed an existing list, add --todo <listId> to reply. For custom ordered replies use --blocks file.json containing an array of {type:"markdown",text}, {type:"todo",id}, {type:"gallery"} with --media files, {type:"diff",sections:[{heading,body,code,files}]} with verified Git excerpts, or {type:"diagram",title,summary,steps:[{title,detail,svg}]}. Never include secrets or private paths. Avoid reposting a list after every checkmark.`;
