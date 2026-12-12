import { Query } from "@effect/ui";
import { Effect, Schema } from "effect";

import { FeedError } from "../domain/Feed.ts";
import { FeedApi } from "../services/FeedApi.ts";
import { FeedEvents } from "../services/FeedEvents.ts";
import { AgentNote } from "../shared/sessions.ts";
import { follow } from "./follow.ts";

export class GetAgentNotes extends Query.StreamService<GetAgentNotes>()("feed/GetAgentNotes", {
  success: Schema.Array(AgentNote),
  error: FeedError,
  idleTimeToLive: "2 minutes",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      const events = yield* FeedEvents;
      return () => follow(events, api.agentNotes, (state) => state, ["memory.updated"]);
    }),
  );
}
