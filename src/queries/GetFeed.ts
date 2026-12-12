import { Query } from "@effect/ui";
import { Effect } from "effect";

import { FeedError, FeedRows } from "../domain/Feed.ts";
import { FeedApi } from "../services/FeedApi.ts";
import { FeedEvents } from "../services/FeedEvents.ts";
import { follow } from "./follow.ts";

export class GetFeed extends Query.StreamService<GetFeed>()("feed/GetFeed", {
  success: FeedRows,
  error: FeedError,
  idleTimeToLive: "2 minutes",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      const events = yield* FeedEvents;
      return () => follow(events, api.feed, state => state, ["post.created", "activity.updated", "author.updated"]);
    }),
  );
}
