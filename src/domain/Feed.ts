import { ReplyBlock } from "../shared/blocks.ts";
import { Activity } from "../shared/activity.ts";
import { Query } from "@effect/ui";
import { Schema } from "effect";

import type * as Api from "../shared/api.ts";
import { Explainer } from "../shared/explainer.ts";

export { Explainer };

export const AuthorKind = Schema.Literals(["user", "agent"]);
export const AgentStatus = Schema.Literals(["idle", "working", "done", "offline"]);
export type AgentStatus = typeof AgentStatus.Type;

export const Author = Schema.Struct({
  id: Schema.String,
  handle: Schema.String,
  name: Schema.String,
  kind: AuthorKind,
  avatar: Schema.String,
  color: Schema.String,
  bio: Schema.String,
  status: AgentStatus,
  paneId: Schema.NullOr(Schema.String),
  t3Url: Schema.optionalKey(Schema.NullOr(Schema.String)),
  createdAt: Schema.String,
});
export type Author = typeof Author.Type;

import { Media } from "../shared/media.ts";
export { Media, MediaKind } from "../shared/media.ts";

export const Post = Schema.Struct({
  choices: Schema.optionalKey(Schema.Array(Schema.String)),
  attention: Schema.optionalKey(Schema.Literals(["ask", "failed"])),
  final: Schema.optionalKey(Schema.Boolean),
  id: Schema.String,
  authorId: Schema.String,
  parentId: Schema.NullOr(Schema.String),
  rootId: Schema.String,
  body: Schema.String,
  createdAt: Schema.String,
  replyCount: Schema.Number,
  author: Author,
  parentAuthorHandle: Schema.NullOr(Schema.String),
  blocks: Schema.optionalKey(Schema.Array(ReplyBlock)),
  media: Schema.optionalKey(Schema.Array(Media)),
  explainer: Schema.optionalKey(Explainer),
});
export type Post = typeof Post.Type;
export const FeedRows = Schema.Array(Schema.Struct({ post: Post, activity: Activity }));

// `seen` is optional on the wire: an API that predates seen tracking omits it, and every reel then counts as unseen.
export const ReelItem = Schema.Struct({ post: Post, media: Media, seen: Schema.optionalKey(Schema.Boolean) });
export type ReelItem = typeof ReelItem.Type;
export const ReelsList = Schema.Struct({ reels: Schema.Array(ReelItem) });
export type ReelsList = typeof ReelsList.Type;

export interface ThreadNode {
  readonly post: Post;
  readonly replies: ReadonlyArray<ThreadNode>;
}
export const ThreadNode = Schema.Struct({
  post: Post,
  replies: Schema.Array(Schema.suspend((): Schema.Codec<ThreadNode> => ThreadNode)),
});

export const Thread = Schema.Struct({ ancestors: Schema.Array(Post), node: ThreadNode });
export type Thread = typeof Thread.Type;

export const Notification = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["reply", "mention"]),
  post: Post,
  read: Schema.Boolean,
  createdAt: Schema.String,
});
export type Notification = typeof Notification.Type;

export const Profile = Schema.Struct({ author: Author, posts: Schema.Array(Post) });
export type Profile = typeof Profile.Type;

export const FeedEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("post.created"), post: Post }),
  Schema.Struct({ type: Schema.Literal("notification.created"), notification: Notification, unread: Schema.Number }),
  Schema.Struct({ type: Schema.Literal("notifications.preference"), mode: Schema.String }),
  Schema.Struct({ type: Schema.Literal("notifications.read"), unread: Schema.Number }),
  Schema.Struct({ type: Schema.Literal("author.updated"), author: Author }),
  Schema.Struct({ type: Schema.Literal("saved.updated") }),
  Schema.Struct({ type: Schema.Literal("todos.updated") }),
  Schema.Struct({ type: Schema.Literal("activity.updated") }),
  Schema.Struct({ type: Schema.Literal("agents.updated") }),
  Schema.Struct({ type: Schema.Literal("reel.seen"), mediaId: Schema.String }),
  Schema.Struct({ type: Schema.Literal("sessions.updated") }),
  Schema.Struct({ type: Schema.Literal("routines.updated") }),
  Schema.Struct({ type: Schema.Literal("routine.trigger"), routineId: Schema.String }),
  Schema.Struct({ type: Schema.Literal("memory.updated") }),
]);
export type FeedEvent = typeof FeedEvent.Type;

// Compile-time check that every wire value fits the Schemas; additive contract fields are ignored when decoding.
type Same<Ui, Wire> = [Wire] extends [Ui] ? true : false;
const contract: [
  Same<Author, Api.Author>,
  Same<Post, Api.Post>,
  Same<Thread, Api.Thread>,
  Same<Notification, Api.Notification>,
  Same<Profile, Api.Profile>,
  Same<FeedEvent, Api.FeedEvent>,
] = [true, true, true, true, true, true];
void contract;

export class FeedError extends Schema.TaggedError<FeedError>()("FeedError", {
  reason: Schema.String,
}) {}

export const NotificationsTag = Query.Tag("notifications");

export const isAgent = (author: Author): boolean => author.kind === "agent";

export const findNode = (node: ThreadNode, id: string): ThreadNode | undefined => {
  if (node.post.id === id) return node;
  for (const reply of node.replies) {
    const found = findNode(reply, id);
    if (found !== undefined) return found;
  }
  return undefined;
};

export const countNodes = (nodes: ReadonlyArray<ThreadNode>): number =>
  nodes.reduce((total, node) => total + 1 + countNodes(node.replies), 0);

// Returns the same tree when the parent isn't in it or the post is already there.
export const insertReply = (node: ThreadNode, post: Post): ThreadNode => {
  if (post.parentId === null || findNode(node, post.id) !== undefined) return node;
  const go = (current: ThreadNode): ThreadNode => {
    if (current.post.id === post.parentId) {
      return {
        post: { ...current.post, replyCount: current.post.replyCount + 1 },
        replies: [...current.replies, { post, replies: [] }],
      };
    }
    let changed = false;
    const replies = current.replies.map((reply) => {
      const next = go(reply);
      if (next !== reply) changed = true;
      return next;
    });
    return changed ? { post: current.post, replies } : current;
  };
  return go(node);
};

export const withAuthor = (post: Post, author: Author): Post =>
  post.authorId === author.id ? { ...post, author } : post;

export const mapThreadPosts = (node: ThreadNode, f: (post: Post) => Post): ThreadNode => ({
  post: f(node.post),
  replies: node.replies.map((reply) => mapThreadPosts(reply, f)),
});

export type BodyToken =
  | { readonly _tag: "Text"; readonly text: string }
  | { readonly _tag: "Mention"; readonly handle: string }
  | { readonly _tag: "Url"; readonly url: string };

const tokenPattern = /(https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?])|(^|[^\w@/])@([A-Za-z0-9_-]{1,32})/g;

export const tokenizeBody = (body: string): ReadonlyArray<BodyToken> => {
  const tokens: Array<BodyToken> = [];
  let last = 0;
  for (const match of body.matchAll(tokenPattern)) {
    const index = match.index;
    if (match[1] !== undefined) {
      if (index > last) tokens.push({ _tag: "Text", text: body.slice(last, index) });
      tokens.push({ _tag: "Url", url: match[1] });
      last = index + match[1].length;
    } else {
      const lead = match[2] ?? "";
      const start = index + lead.length;
      if (start > last) tokens.push({ _tag: "Text", text: body.slice(last, start) });
      tokens.push({ _tag: "Mention", handle: match[3] ?? "" });
      last = start + 1 + (match[3] ?? "").length;
    }
  }
  if (last < body.length) tokens.push({ _tag: "Text", text: body.slice(last) });
  return tokens;
};

export const relativeTime = (iso: string, now: number): string => {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 5) return "now";
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const date = new Date(then);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString("en-US", sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
};

export const initials = (author: Author): string => {
  const words = author.name.trim().split(/\s+/).filter((word) => word !== "");
  const letters = words.length >= 2 ? `${words[0]![0]}${words[1]![0]}` : (words[0] ?? author.handle).slice(0, 2);
  return letters.toUpperCase();
};

export const MAX_POST_LENGTH = 2000;
