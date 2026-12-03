import { Command } from "@effect/ui";
import { Effect, Schema } from "effect";

import { FeedApi } from "../services/FeedApi.ts";

/** Records on the server that HUMAN watched a reel. Silent: the live `reel.seen` event updates every view. */
export class MarkReelSeen extends Command.Service<MarkReelSeen>()("feed/MarkReelSeen", {
  args: { mediaId: Schema.String },
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      return ({ mediaId }) => api.markReelSeen(mediaId).pipe(Effect.ignore);
    }),
  );
}
