// Wire contract between server/, bin/feed, dispatcher/ and the UI. Type-only so Node can strip it.
import type { Explainer } from "./explainer.ts";

export type { Explainer };

export type AuthorKind = "user" | "agent";

export type AgentStatus = "idle" | "working" | "done" | "offline";

export interface Author {
  readonly id: string;
  readonly handle: string;
  readonly name: string;
  readonly kind: AuthorKind;
  readonly avatar: string;
  readonly color: string;
  readonly bio: string;
  readonly status: AgentStatus;
  readonly t3Url?: string | null;
  readonly paneId: string | null;
  readonly createdAt: string;
}

export type MediaKind = "reel" | "video" | "image";

export interface Media {
  readonly id: string;
  readonly kind: MediaKind;
  readonly url: string;
  readonly caption: string;
  readonly width: number | null;
  readonly height: number | null;
  readonly durationMs: number | null;
  readonly cardId: string | null;
  readonly cardUrl: string | null;
}

export interface Post {
  readonly id: string;
  readonly authorId: string;
  readonly parentId: string | null;
  readonly rootId: string;
  readonly body: string;
  readonly createdAt: string;
  readonly replyCount: number;
  readonly author: Author;
  readonly parentAuthorHandle: string | null;
  readonly choices?: readonly string[];
  readonly blocks?: ReadonlyArray<import("./blocks.ts").ReplyBlock>;
  readonly media?: ReadonlyArray<Media>;
  readonly explainer?: Explainer;
}

export interface ThreadNode {
  readonly post: Post;
  readonly replies: ReadonlyArray<ThreadNode>;
}

export interface Thread {
  readonly ancestors: ReadonlyArray<Post>;
  readonly node: ThreadNode;
}

export type NotificationKind = "reply" | "mention";

export interface Notification {
  readonly id: string;
  readonly kind: NotificationKind;
  readonly post: Post;
  readonly read: boolean;
  readonly createdAt: string;
}

export interface Profile {
  readonly author: Author;
  readonly posts: ReadonlyArray<Post>;
}

export interface CreatePostRequest {
  readonly body: string;
  readonly parentId?: string | null;
  readonly as?: string;
}

export type FeedEvent =
  | { readonly type: "post.created"; readonly post: Post }
  | { readonly type: "notification.created"; readonly notification: Notification; readonly unread: number }
  | { readonly type: "notifications.preference"; readonly mode: string }
  | { readonly type: "notifications.read"; readonly unread: number }
  | { readonly type: "author.updated"; readonly author: Author }
  | { readonly type: "saved.updated" }
  | { readonly type: "todos.updated" }
  | { readonly type: "activity.updated" }
  | { readonly type: "agents.updated" }
  | { readonly type: "reel.seen"; readonly mediaId: string }
  | { readonly type: "sessions.updated" }
  | { readonly type: "routines.updated" }
  | { readonly type: "routine.trigger"; readonly routineId: string }
  | { readonly type: "memory.updated" };

export { USER_HANDLE, USER_NAME } from "./user.ts";

export const ApiPaths = {
  feed: "/api/feed",
  post: (id: string) => `/api/posts/${id}`,
  posts: "/api/posts",
  notifications: "/api/notifications",
  notificationsRead: "/api/notifications/read",
  authors: "/api/authors",
  author: (handle: string) => `/api/authors/${handle}`,
  events: "/api/events",
  agents: "/api/agents",
  agent: (handle: string) => `/api/agents/${handle}`,
  models: "/api/models",
  memory: "/api/memory",
  memoryNotes: "/api/memory/notes",
  memoryNote: (handle: string) => `/api/memory/notes/${handle}`,
  recall: "/api/recall",
  remember: "/api/remember",
  entity: (id: string) => `/api/entities/${id}`,
  reels: "/api/reels?limit=200",
  reelSeen: (mediaId: string) => `/api/reels/${mediaId}/seen`,
  media: (id: string) => `/api/media/${id}`,
  sessions: "/api/sessions",
  session: (id: string) => `/api/sessions/${id}`,
  sessionReset: (id: string) => `/api/sessions/${id}/reset`,
  routines: "/api/routines",
  routine: (id: string) => `/api/routines/${id}`,
  routineRun: (id: string) => `/api/routines/${id}/run`,
  explainers: "/api/explainers",
  explainer: (id: string) => `/api/explainers/${id}`,
} as const;

// GET  /api/feed?before=<iso>&limit=50   -> { posts: Post[] }         top-level posts (parentId null), newest first
// GET  /api/posts/:id                     -> Thread                   ancestors oldest first, nested replies oldest first
// POST /api/posts  CreatePostRequest      -> { post: Post }           `as` defaults to the user; unknown agent handles auto-register
// GET  /api/notifications                 -> { notifications: Notification[], unread: number }  newest first
// POST /api/notifications/read  {ids?}    -> { unread: number }       no ids marks all read
// GET  /api/authors                       -> { authors: Author[] }
// PATCH /api/authors/:handle  partial Author fields (name, avatar, color, bio, status, paneId) -> { author: Author }
// GET  /api/authors/:handle               -> Profile                  top-level posts and replies by that author, newest first
// GET  /api/events                        -> text/event-stream, each `data:` line is one FeedEvent JSON
// Notifications: created for the user when a non-user posts a reply whose parent is by the user, or a body containing @<user handle>.

// GET    /api/agents                         -> { config, agents: AgentView[] }
// PUT    /api/agents  AgentsConfig           -> { config, agents }
// POST   /api/agents  ConfiguredAgent        -> { config, agents }
// PATCH  /api/agents/:handle  partial agent  -> { config, agents }
// DELETE /api/agents/:handle                 -> { config, agents }
// SSE also emits { type: "agents.updated" } after a config change (file or API).

// GET  /api/memory?type=&q=     -> { entities, catalog, status } or { hits } when q is set
// GET  /api/recall?q=&n=        -> { query, hits }
// POST /api/remember            -> { entity }
// GET  /api/entities/:id        -> { entity }
