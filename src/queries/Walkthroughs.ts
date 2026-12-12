import { Command, Query } from "@effect/ui";
import { Effect, Schema } from "effect";

import { FeedError } from "../domain/Feed.ts";
import { WalkthroughList } from "../shared/explainer.ts";
import { FeedApi } from "../services/FeedApi.ts";
import { FeedEvents } from "../services/FeedEvents.ts";
import { follow } from "./follow.ts";

export class GetWalkthroughs extends Query.StreamService<GetWalkthroughs>()("feed/GetWalkthroughs", {
  success: WalkthroughList,
  error: FeedError,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      const events = yield* FeedEvents;
      return () => follow(events, api.walkthroughs, state => state, ["post.created", "activity.updated"]);
    }),
  );
}

export class MarkWalkthroughSeen extends Command.Service<MarkWalkthroughSeen>()("feed/MarkWalkthroughSeen", {
  args: { id: Schema.String },
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      return ({ id }) => api.markWalkthroughSeen(id).pipe(Effect.ignore);
    }),
  );
}
