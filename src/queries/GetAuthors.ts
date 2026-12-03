import { Query } from "@effect/ui";
import { Effect, Schema } from "effect";

import { Author, FeedError } from "../domain/Feed.ts";
import { FeedApi } from "../services/FeedApi.ts";
import { FeedEvents } from "../services/FeedEvents.ts";
import { follow } from "./follow.ts";

export class GetAuthors extends Query.StreamService<GetAuthors>()("feed/GetAuthors", {
  success: Schema.Array(Author),
  error: FeedError,
  idleTimeToLive: "10 minutes",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      const events = yield* FeedEvents;
      return () =>
        follow(events, api.authors, (authors, event): ReadonlyArray<Author> => {
          switch (event.type) {
            case "author.updated":
              return authors.some((a) => a.id === event.author.id)
                ? authors.map((a) => (a.id === event.author.id ? event.author : a))
                : [...authors, event.author];
            case "post.created":
              return authors.some((a) => a.id === event.post.author.id) ? authors : [...authors, event.post.author];
            default:
              return authors;
          }
        }, ["agents.updated"]);
    }),
  );
}
