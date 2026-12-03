import { Query } from "@effect/ui";
import { Effect, Schema } from "effect";

import { FeedError, insertReply, mapThreadPosts, Thread, withAuthor } from "../domain/Feed.ts";
import { FeedApi } from "../services/FeedApi.ts";
import { FeedEvents } from "../services/FeedEvents.ts";
import { follow } from "./follow.ts";

export const ThreadState = Schema.Struct({ thread: Thread, fresh: Schema.Array(Schema.String) });
export type ThreadState = typeof ThreadState.Type;

export class GetThread extends Query.StreamService<GetThread>()("feed/GetThread", {
  args: { id: Schema.String },
  success: ThreadState,
  error: FeedError,
  idleTimeToLive: "2 minutes",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      const events = yield* FeedEvents;
      return ({ id }) =>
        follow(
          events,
          Effect.map(api.thread(id), (thread): ThreadState => ({ thread, fresh: [] })),
          (state, event): ThreadState => {
            switch (event.type) {
              case "post.created": {
                const node = insertReply(state.thread.node, event.post);
                if (node === state.thread.node) return state;
                return { thread: { ...state.thread, node }, fresh: [event.post.id, ...state.fresh].slice(0, 50) };
              }
              case "author.updated": {
                const update = (post: Parameters<typeof withAuthor>[0]) => withAuthor(post, event.author);
                return {
                  ...state,
                  thread: { ancestors: state.thread.ancestors.map(update), node: mapThreadPosts(state.thread.node, update) },
                };
              }
              default:
                return state;
            }
          },
        );
    }),
  );
}
