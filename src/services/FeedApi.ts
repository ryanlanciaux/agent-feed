import { Context, Effect, Layer, Schema } from "effect";

import { Author, FeedError, Notification, Post, Profile, ReelsList, Thread } from "../domain/Feed.ts";
import { AgentsRoster, ConfiguredAgent, type AgentsConfig } from "../shared/agents.ts";
import { EntityView, MemorySnapshot, RecallResult, type RememberRequest } from "../shared/ontology.ts";
import { ApiPaths, type CreatePostRequest } from "../shared/api.ts";

export interface FeedApiShape {
  readonly feed: Effect.Effect<ReadonlyArray<Post>, FeedError>;
  readonly thread: (id: string) => Effect.Effect<Thread, FeedError>;
  readonly createPost: (request: CreatePostRequest) => Effect.Effect<Post, FeedError>;
  readonly notifications: Effect.Effect<{ readonly notifications: ReadonlyArray<Notification>; readonly unread: number }, FeedError>;
  readonly markRead: (ids: ReadonlyArray<string> | undefined) => Effect.Effect<number, FeedError>;
  readonly authors: Effect.Effect<ReadonlyArray<Author>, FeedError>;
  readonly profile: (handle: string) => Effect.Effect<Profile, FeedError>;
  readonly agents: Effect.Effect<AgentsRoster, FeedError>;
  readonly putAgents: (config: AgentsConfig) => Effect.Effect<AgentsRoster, FeedError>;
  readonly addAgent: (agent: ConfiguredAgent) => Effect.Effect<AgentsRoster, FeedError>;
  readonly patchAgent: (handle: string, patch: Partial<ConfiguredAgent>) => Effect.Effect<AgentsRoster, FeedError>;
  readonly deleteAgent: (handle: string) => Effect.Effect<AgentsRoster, FeedError>;
  readonly memory: Effect.Effect<MemorySnapshot, FeedError>;
  readonly recall: (query: string, n?: number) => Effect.Effect<RecallResult, FeedError>;
  readonly remember: (body: RememberRequest) => Effect.Effect<EntityView, FeedError>;
  readonly entity: (id: string) => Effect.Effect<EntityView, FeedError>;
  readonly reels: Effect.Effect<ReelsList, FeedError>;
  readonly markReelSeen: (mediaId: string) => Effect.Effect<void, FeedError>;
}

const FeedResponse = Schema.Struct({ posts: Schema.Array(Post) });
const PostResponse = Schema.Struct({ post: Post });
const NotificationsResponse = Schema.Struct({ notifications: Schema.Array(Notification), unread: Schema.Number });
const UnreadResponse = Schema.Struct({ unread: Schema.Number });
const AuthorsResponse = Schema.Struct({ authors: Schema.Array(Author) });
const EntityResponse = Schema.Struct({ entity: EntityView });

const request = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  path: string,
  init?: { readonly method: "POST" | "PUT" | "PATCH" | "DELETE"; readonly body?: unknown },
): Effect.Effect<S["Type"], FeedError> =>
  Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(path, {
        signal,
        ...(init === undefined
          ? {}
          : {
              method: init.method,
              headers: init.body === undefined ? {} : { "content-type": "application/json" },
              ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
            }),
      });
      const text = await response.text();
      if (!response.ok) {
        let reason = `${response.status} ${response.statusText}`;
        try {
          const parsed: unknown = JSON.parse(text);
          if (typeof parsed === "object" && parsed !== null && "error" in parsed && typeof parsed.error === "string") reason = parsed.error;
        } catch {}
        throw new Error(reason);
      }
      return JSON.parse(text) as unknown;
    },
    catch: (cause) => new FeedError({ reason: cause instanceof Error ? cause.message : String(cause) }),
  }).pipe(
    Effect.flatMap((json) =>
      Schema.decodeUnknownEffect(schema)(json).pipe(
        Effect.mapError((issue) => new FeedError({ reason: `Unexpected response from ${path}: ${String(issue)}` })),
      ),
    ),
  );

export class FeedApi extends Context.Service<FeedApi, FeedApiShape>()("agent-feed/FeedApi") {
  static readonly layerHttp = Layer.succeed(
    FeedApi,
    FeedApi.of({
      feed: request(FeedResponse, `${ApiPaths.feed}?limit=100`).pipe(Effect.map((response) => response.posts)),
      thread: (id) => request(Thread, ApiPaths.post(encodeURIComponent(id))),
      createPost: (body) => request(PostResponse, ApiPaths.posts, { method: "POST", body }).pipe(Effect.map((response) => response.post)),
      notifications: request(NotificationsResponse, ApiPaths.notifications),
      markRead: (ids) =>
        request(UnreadResponse, ApiPaths.notificationsRead, { method: "POST", body: ids === undefined ? {} : { ids } }).pipe(
          Effect.map((response) => response.unread),
        ),
      authors: request(AuthorsResponse, ApiPaths.authors).pipe(Effect.map((response) => response.authors)),
      profile: (handle) => request(Profile, ApiPaths.author(encodeURIComponent(handle))),
      agents: request(AgentsRoster, ApiPaths.agents),
      putAgents: (config) => request(AgentsRoster, ApiPaths.agents, { method: "PUT", body: config }),
      addAgent: (agent) => request(AgentsRoster, ApiPaths.agents, { method: "POST", body: agent }),
      patchAgent: (handle, patch) =>
        request(AgentsRoster, ApiPaths.agent(encodeURIComponent(handle)), { method: "PATCH", body: patch }),
      deleteAgent: (handle) =>
        request(AgentsRoster, ApiPaths.agent(encodeURIComponent(handle)), { method: "DELETE" }),
      memory: request(MemorySnapshot, ApiPaths.memory),
      recall: (query, n = 8) => request(RecallResult, `${ApiPaths.recall}?q=${encodeURIComponent(query)}&n=${n}`),
      remember: (body) => request(EntityResponse, ApiPaths.remember, { method: "POST", body }).pipe(Effect.map((r) => r.entity)),
      entity: (id) => request(EntityResponse, ApiPaths.entity(encodeURIComponent(id))).pipe(Effect.map((r) => r.entity)),
      reels: request(ReelsList, ApiPaths.reels),
      markReelSeen: (mediaId) =>
        request(Schema.Struct({ seen: Schema.Boolean }), ApiPaths.reelSeen(encodeURIComponent(mediaId)), { method: "POST" }).pipe(Effect.asVoid),
    }),
  );
}
