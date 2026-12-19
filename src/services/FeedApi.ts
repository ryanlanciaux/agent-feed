import { PoolStatus } from "../shared/pool.ts";
import { SavedItems } from "../shared/blocks.ts";
import { Context, Effect, Layer, Schema } from "effect";

import { TodoList } from "../shared/todos.ts";
import { WalkthroughList } from "../shared/explainer.ts";
import { Answer } from "../shared/activity.ts";
import { FeedRows, Author, FeedError, Notification, Post, Profile, ReelsList, Thread } from "../domain/Feed.ts";
import { AgentsRoster, ConfiguredAgent, ModelsCatalog, AgentsConfig } from "../shared/agents.ts";
import { EntityView, MemorySnapshot, RecallResult, type RememberRequest } from "../shared/ontology.ts";
import { CreateRoutineRequest, Routine, RoutinesList } from "../shared/schedule.ts";
import { AgentNote, AgentNotesList, AgentSession, SessionsList } from "../shared/sessions.ts";
import { ApiPaths, type CreatePostRequest } from "../shared/api.ts";

export interface FeedApiShape {
  readonly feed: Effect.Effect<typeof FeedRows.Type, FeedError>;
  readonly pool: Effect.Effect<PoolStatus, FeedError>;
  readonly steerWorker: (id: string, rootId: string, owner: string, note: string) => Effect.Effect<void, FeedError>;
  readonly stopWorker: (id: string, rootId: string, owner: string) => Effect.Effect<void, FeedError>;
  readonly ask: (query: string, project: string, context: string) => Effect.Effect<Answer, FeedError>;
  readonly thread: (id: string) => Effect.Effect<Thread, FeedError>;
  readonly createPost: (request: CreatePostRequest) => Effect.Effect<Post, FeedError>;
  readonly setAlerts: (mode: string) => Effect.Effect<void, FeedError>;
  readonly notifications: Effect.Effect<{ readonly mode: string; readonly notifications: ReadonlyArray<Notification>; readonly unread: number }, FeedError>;
  readonly markRead: (ids: ReadonlyArray<string> | undefined) => Effect.Effect<number, FeedError>;
  readonly authors: Effect.Effect<ReadonlyArray<Author>, FeedError>;
  readonly profile: (handle: string) => Effect.Effect<Profile, FeedError>;
  readonly config: Effect.Effect<AgentsConfig, FeedError>;
  readonly agents: Effect.Effect<AgentsRoster, FeedError>;
  readonly models: Effect.Effect<ModelsCatalog, FeedError>;
  readonly putAgents: (config: AgentsConfig) => Effect.Effect<AgentsRoster, FeedError>;
  readonly addAgent: (agent: ConfiguredAgent) => Effect.Effect<AgentsRoster, FeedError>;
  readonly patchAgent: (handle: string, patch: Partial<ConfiguredAgent>) => Effect.Effect<AgentsRoster, FeedError>;
  readonly deleteAgent: (handle: string) => Effect.Effect<AgentsRoster, FeedError>;
  readonly memory: Effect.Effect<MemorySnapshot, FeedError>;
  readonly recall: (query: string, n?: number) => Effect.Effect<RecallResult, FeedError>;
  readonly remember: (body: RememberRequest) => Effect.Effect<EntityView, FeedError>;
  readonly entity: (id: string) => Effect.Effect<EntityView, FeedError>;
  readonly agentNotes: Effect.Effect<ReadonlyArray<AgentNote>, FeedError>;
  readonly setAgentNote: (handle: string, notes: string) => Effect.Effect<AgentNote, FeedError>;
  readonly sessions: Effect.Effect<ReadonlyArray<AgentSession>, FeedError>;
  readonly resetSession: (id: string) => Effect.Effect<AgentSession, FeedError>;
  readonly routines: Effect.Effect<ReadonlyArray<Routine>, FeedError>;
  readonly createRoutine: (body: CreateRoutineRequest) => Effect.Effect<Routine, FeedError>;
  readonly patchRoutine: (id: string, patch: Record<string, unknown>) => Effect.Effect<Routine, FeedError>;
  readonly deleteRoutine: (id: string) => Effect.Effect<void, FeedError>;
  readonly triggerRoutine: (id: string) => Effect.Effect<void, FeedError>;
  readonly saved: Effect.Effect<typeof SavedItems.Type, FeedError>;
  readonly pinPost: (id: string, pinned: boolean) => Effect.Effect<void, FeedError>;
  readonly todos: Effect.Effect<readonly TodoList[], FeedError>;
  readonly walkthroughs: Effect.Effect<typeof WalkthroughList.Type, FeedError>;
  readonly markWalkthroughSeen: (id: string) => Effect.Effect<void, FeedError>;
  readonly reels: Effect.Effect<ReelsList, FeedError>;
  readonly markReelSeen: (mediaId: string) => Effect.Effect<void, FeedError>;
}

const PostResponse = Schema.Struct({ post: Post });
const NotificationsResponse = Schema.Struct({ mode: Schema.String, notifications: Schema.Array(Notification), unread: Schema.Number });
const UnreadResponse = Schema.Struct({ unread: Schema.Number });
const AuthorsResponse = Schema.Struct({ authors: Schema.Array(Author) });
const EntityResponse = Schema.Struct({ entity: EntityView });
const NoteResponse = Schema.Struct({ note: AgentNote });
const SessionResponse = Schema.Struct({ session: AgentSession });
const RoutineResponse = Schema.Struct({ routine: Routine });

const makeRequest = (base: string) => <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  path: string,
  init?: { readonly method: "POST" | "PUT" | "PATCH" | "DELETE"; readonly body?: unknown },
): Effect.Effect<S["Type"], FeedError> =>
  Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(`${base}${path}`, {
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
  static readonly layerHttpAt = (baseUrl: string) => {
    const request = makeRequest(baseUrl.replace(/\/+$/, ""));
    return Layer.succeed(
      FeedApi,
      FeedApi.of({
      feed: request(FeedRows, "/api/activity"),
      pool: request(PoolStatus, "/api/pool"),
      steerWorker: (id, rootId, owner, note) => request(Schema.Struct({ status: Schema.String }), `/api/workers/${encodeURIComponent(id)}/steer`, {
        method: "POST", body: { rootId, owner, note },
      }).pipe(Effect.asVoid),
      stopWorker: (id, rootId, owner) => request(Schema.Struct({ status: Schema.String }), `/api/workers/${encodeURIComponent(id)}/stop`, {
        method: "POST", body: { rootId, owner },
      }).pipe(Effect.asVoid),
      ask: (q, project, context) => request(Answer, "/api/ask", { method: "POST", body: { q, project, context } }),
      thread: (id) => request(Thread, ApiPaths.post(encodeURIComponent(id))),
      createPost: (body) => request(PostResponse, ApiPaths.posts, { method: "POST", body }).pipe(Effect.map((response) => response.post)),
      setAlerts: mode => request(Schema.Struct({ mode: Schema.String }), "/api/notifications/preference", { method: "PUT", body: { mode } }).pipe(Effect.asVoid),
      notifications: request(NotificationsResponse, ApiPaths.notifications),
      markRead: (ids) =>
        request(UnreadResponse, ApiPaths.notificationsRead, { method: "POST", body: ids === undefined ? {} : { ids } }).pipe(
          Effect.map((response) => response.unread),
        ),
      authors: request(AuthorsResponse, ApiPaths.authors).pipe(Effect.map((response) => response.authors)),
      profile: (handle) => request(Profile, ApiPaths.author(encodeURIComponent(handle))),
      config: request(AgentsConfig, "/api/agents/config"),
      agents: request(AgentsRoster, ApiPaths.agents),
      models: request(ModelsCatalog, ApiPaths.models),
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
      agentNotes: request(AgentNotesList, ApiPaths.memoryNotes).pipe(Effect.map((r) => r.notes)),
      setAgentNote: (handle, notes) =>
        request(NoteResponse, ApiPaths.memoryNote(encodeURIComponent(handle)), { method: "PUT", body: { notes } }).pipe(Effect.map((r) => r.note)),
      sessions: request(SessionsList, ApiPaths.sessions).pipe(Effect.map((r) => r.sessions)),
      resetSession: (id) =>
        request(SessionResponse, ApiPaths.sessionReset(encodeURIComponent(id)), { method: "POST" }).pipe(Effect.map((r) => r.session)),
      routines: request(RoutinesList, ApiPaths.routines).pipe(Effect.map((r) => r.routines)),
      createRoutine: (body) =>
        request(RoutineResponse, ApiPaths.routines, { method: "POST", body }).pipe(Effect.map((r) => r.routine)),
      patchRoutine: (id, patch) =>
        request(RoutineResponse, ApiPaths.routine(encodeURIComponent(id)), { method: "PATCH", body: patch }).pipe(Effect.map((r) => r.routine)),
      deleteRoutine: (id) =>
        request(Schema.Struct({ deleted: Schema.String }), ApiPaths.routine(encodeURIComponent(id)), { method: "DELETE" }).pipe(Effect.asVoid),
      triggerRoutine: (id) =>
        request(Schema.Struct({ triggered: Schema.Boolean }), ApiPaths.routineRun(encodeURIComponent(id)), { method: "POST" }).pipe(Effect.asVoid),
      saved: request(SavedItems, "/api/saved"),
      pinPost: (id, pinned) => request(Schema.Struct({ pinned: Schema.Boolean }), "/api/saved/" + encodeURIComponent(id),
        { method: "PUT", body: { pinned } }).pipe(Effect.asVoid),
      todos: request(Schema.Array(TodoList), "/api/todos"),
      walkthroughs: request(WalkthroughList, "/api/walkthroughs"),
      markWalkthroughSeen: id => request(Schema.Struct({ seen: Schema.Boolean }), `/api/walkthroughs/${encodeURIComponent(id)}/seen`, { method: "POST" }).pipe(Effect.asVoid),
      reels: request(ReelsList, ApiPaths.reels),
      markReelSeen: (mediaId) =>
        request(Schema.Struct({ seen: Schema.Boolean }), ApiPaths.reelSeen(encodeURIComponent(mediaId)), { method: "POST" }).pipe(Effect.asVoid),
    }),
    );
  };
  static readonly layerHttp = FeedApi.layerHttpAt("");
}
