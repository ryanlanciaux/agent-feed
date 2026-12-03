import { Query } from "@effect/ui";
import { Effect, Schema } from "effect";

import { FeedError, Post, withAuthor } from "../domain/Feed.ts";
import { FeedApi } from "../services/FeedApi.ts";
import { FeedEvents } from "../services/FeedEvents.ts";
import { follow } from "./follow.ts";

export const FeedState = Schema.Struct({ posts: Schema.Array(Post), fresh: Schema.Array(Schema.String) });
export type FeedState = typeof FeedState.Type;

export class GetFeed extends Query.StreamService<GetFeed>()("feed/GetFeed", {
  success: FeedState,
  error: FeedError,
  idleTimeToLive: "10 minutes",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      const events = yield* FeedEvents;
      return () =>
        follow(
          events,
          Effect.map(api.feed, (posts): FeedState => ({ posts, fresh: [] })),
          (state, event): FeedState => {
            switch (event.type) {
              case "post.created": {
                const post = event.post;
                if (post.parentId !== null) {
                  return state.posts.some((p) => p.id === post.parentId)
                    ? { ...state, posts: state.posts.map((p) => (p.id === post.parentId ? { ...p, replyCount: p.replyCount + 1 } : p)) }
                    : state;
                }
                if (state.posts.some((p) => p.id === post.id)) return state;
                return { posts: [post, ...state.posts], fresh: [post.id, ...state.fresh].slice(0, 50) };
              }
              case "author.updated":
                return { ...state, posts: state.posts.map((post) => withAuthor(post, event.author)) };
              default:
                return state;
            }
          },
        );
    }),
  );
}
