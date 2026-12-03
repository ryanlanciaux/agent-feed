import { Query } from "@effect/ui";
import { Effect } from "effect";

import { FeedError, ReelsList } from "../domain/Feed.ts";
import { FeedApi } from "../services/FeedApi.ts";
import { FeedEvents } from "../services/FeedEvents.ts";
import { follow } from "./follow.ts";

export class GetReels extends Query.StreamService<GetReels>()("feed/GetReels", {
  success: ReelsList,
  error: FeedError,
  idleTimeToLive: "2 minutes",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      const events = yield* FeedEvents;
      return () => follow(events, api.reels, (state) => state, ["post.created", "reel.seen"]);
    }),
  );
}
