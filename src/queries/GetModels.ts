import { Query } from "@effect/ui";
import { Effect } from "effect";

import { FeedError } from "../domain/Feed.ts";
import { FeedApi } from "../services/FeedApi.ts";
import { ModelsCatalog } from "../shared/agents.ts";

export class GetModels extends Query.Service<GetModels>()("feed/GetModels", {
  success: ModelsCatalog,
  error: FeedError,
  staleTime: "5 minutes",
  idleTimeToLive: "10 minutes",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      return () => api.models;
    }),
  );
}
