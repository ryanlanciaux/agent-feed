import { Command, Query, UiSchema } from "@effect/ui";
import { Effect, Schema } from "effect";
import { FeedError } from "../domain/Feed.ts";
import { FeedApi } from "../services/FeedApi.ts";
import { FeedEvents } from "../services/FeedEvents.ts";
import { SavedItems } from "../shared/blocks.ts";
import { follow } from "./follow.ts";

export class GetSaved extends Query.StreamService<GetSaved>()("feed/GetSaved", {
  success: SavedItems, error: FeedError,
}) {
  static readonly layer = this.toLayer(Effect.gen(function* () {
    const api = yield* FeedApi;
    const events = yield* FeedEvents;
    return () => follow(events, api.saved, state => state, ["saved.updated", "post.created", "memory.updated"]);
  }));
}

export const PinResult = UiSchema.TaggedEnum({ Finished: { error: Schema.String } });
export class PinPost extends Command.Service<PinPost>()("feed/PinPost", {
  args: { id: Schema.String, pinned: Schema.Boolean }, mode: "queue", success: PinResult,
}) {
  static readonly layer = this.toLayer(Effect.gen(function* () {
    const api = yield* FeedApi;
    return ({ id, pinned }) => api.pinPost(id, pinned).pipe(Effect.match({
      onSuccess: () => PinResult.Finished({ error: "" }),
      onFailure: e => PinResult.Finished({ error: e.reason }),
    }));
  }));
}
