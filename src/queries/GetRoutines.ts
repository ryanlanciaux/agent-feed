import { Query } from "@effect/ui";
import { Effect, Schema } from "effect";

import { FeedError } from "../domain/Feed.ts";
import { FeedApi } from "../services/FeedApi.ts";
import { FeedEvents } from "../services/FeedEvents.ts";
import { Routine } from "../shared/schedule.ts";
import { follow } from "./follow.ts";

export class GetRoutines extends Query.StreamService<GetRoutines>()("feed/GetRoutines", {
  success: Schema.Array(Routine),
  error: FeedError,
  idleTimeToLive: "2 minutes",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      const events = yield* FeedEvents;
      return () => follow(events, api.routines, (state) => state, ["routines.updated"]);
    }),
  );
}
