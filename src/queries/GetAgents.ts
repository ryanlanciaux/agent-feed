import { Query } from "@effect/ui";
import { Effect } from "effect";

import { FeedError } from "../domain/Feed.ts";
import { AgentsConfig, AgentsRoster } from "../shared/agents.ts";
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
      return () => follow(events, api.agents, (state) => state, ["agents.updated", "author.updated", "sessions.updated"]);
    }),
  );
}

// The composer should never wait for terminal discovery or provider login probes.
export class GetRoutingConfig extends Query.StreamService<GetRoutingConfig>()("feed/GetRoutingConfig", {
  success: AgentsConfig,
  error: FeedError,
  idleTimeToLive: "10 minutes",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      const events = yield* FeedEvents;
      return () => follow(events, api.config, (state) => state, ["agents.updated"]);
    }),
  );
}
