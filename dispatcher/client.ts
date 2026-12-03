import type { FeedEvent, Notification, Thread, ThreadNode } from "../src/shared/api.ts";
import type { FeedAuthor, FeedPost, AuthorPatch } from "../server/db.ts";
import type { EntityView, ProjectCatalogEntry, RecallHit, RememberRequest } from "../src/shared/ontology.ts";

export type { FeedAuthor, FeedPost };

export const DEFAULT_FEED_URL = "http://127.0.0.1:5361";

export class FeedClient {
  readonly base: string;
  constructor(base: string = process.env.FEED_URL ?? DEFAULT_FEED_URL) {
    this.base = base.replace(/\/+$/, "");
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await fetch(this.base + path, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}),
    });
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

  createPost(body: string, opts: { parentId?: string | null; as?: string; final?: boolean } = {}): Promise<FeedPost> {
    return this.call<{ post: FeedPost }>("POST", "/api/posts", { body, ...opts }).then((r) => r.post);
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
  return `${head}\n${body}`;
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
