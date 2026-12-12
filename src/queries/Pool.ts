import { Query } from "@effect/ui";
import { Effect } from "effect";
import { FeedError } from "../domain/Feed.ts";
import { PoolStatus } from "../shared/pool.ts";
import { FeedApi } from "../services/FeedApi.ts";
import { FeedEvents } from "../services/FeedEvents.ts";
import { follow } from "./follow.ts";

export class GetPool extends Query.StreamService<GetPool>()("feed/GetPool", {
  success: PoolStatus, error: FeedError,
}) {
  static readonly layer = this.toLayer(Effect.gen(function* () {
    const api = yield* FeedApi;
    const events = yield* FeedEvents;
    return () => follow(events, api.pool, state => state, ["post.created", "activity.updated", "agents.updated"]);
  }));
}
