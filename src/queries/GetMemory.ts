import { Query } from "@effect/ui";
import { Effect } from "effect";

import { FeedError } from "../domain/Feed.ts";
import { MemorySnapshot } from "../shared/ontology.ts";
import { FeedApi } from "../services/FeedApi.ts";
import { FeedEvents } from "../services/FeedEvents.ts";
import { follow } from "./follow.ts";

export class GetMemory extends Query.StreamService<GetMemory>()("feed/GetMemory", {
  success: MemorySnapshot,
  error: FeedError,
  idleTimeToLive: "2 minutes",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      const events = yield* FeedEvents;
      return () => follow(events, api.memory, (state) => state, ["memory.updated"]);
    }),
  );
}
