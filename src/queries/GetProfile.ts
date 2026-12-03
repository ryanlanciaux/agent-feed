import { Query } from "@effect/ui";
import { Effect, Schema } from "effect";

import { FeedError, Profile, withAuthor } from "../domain/Feed.ts";
import { FeedApi } from "../services/FeedApi.ts";
import { FeedEvents } from "../services/FeedEvents.ts";
import { follow } from "./follow.ts";

export class GetProfile extends Query.StreamService<GetProfile>()("feed/GetProfile", {
  args: { handle: Schema.String },
  success: Profile,
  error: FeedError,
  idleTimeToLive: "2 minutes",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      const events = yield* FeedEvents;
      return ({ handle }) =>
        follow(events, api.profile(handle), (profile, event): Profile => {
          switch (event.type) {
            case "post.created": {
              const post = event.post;
              if (post.author.id === profile.author.id) {
                return profile.posts.some((p) => p.id === post.id) ? profile : { ...profile, posts: [post, ...profile.posts] };
              }
              return profile.posts.some((p) => p.id === post.parentId)
                ? { ...profile, posts: profile.posts.map((p) => (p.id === post.parentId ? { ...p, replyCount: p.replyCount + 1 } : p)) }
                : profile;
            }
            case "author.updated":
              return event.author.id === profile.author.id
                ? { author: event.author, posts: profile.posts.map((post) => withAuthor(post, event.author)) }
                : { ...profile, posts: profile.posts.map((post) => withAuthor(post, event.author)) };
            default:
              return profile;
          }
        });
    }),
  );
}
