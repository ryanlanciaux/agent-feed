import { Query } from "@effect/ui";
import { Effect } from "effect";

import { FeedError } from "../domain/Feed.ts";
import { AgentsRoster } from "../shared/agents.ts";
import { FeedApi } from "../services/FeedApi.ts";
import { FeedEvents } from "../services/FeedEvents.ts";
import { follow } from "./follow.ts";

export class GetAgents extends Query.StreamService<GetAgents>()("feed/GetAgents", {
  success: AgentsRoster,
  error: FeedError,
  idleTimeToLive: "10 minutes",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      const events = yield* FeedEvents;
      return () => follow(events, api.agents, (state) => state, ["agents.updated", "author.updated"]);
    }),
  );
}
