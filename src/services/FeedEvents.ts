import { Context, Effect, Layer, PubSub, Schema, Scope } from "effect";

import { notifyInBackground } from "./alerts.ts";
import { FeedEvent } from "../domain/Feed.ts";
import { ApiPaths } from "../shared/api.ts";

// `Reconnected` follows an SSE reconnect: events may have been missed, so followers refetch.
export type LiveEvent = FeedEvent | { readonly type: "Reconnected" };

export interface FeedEventsShape {
  readonly subscribe: Effect.Effect<PubSub.Subscription<LiveEvent>, never, Scope.Scope>;
  readonly publish: (event: LiveEvent) => Effect.Effect<void>;
}

const decodeEvent = Schema.decodeUnknownOption(Schema.fromJsonString(FeedEvent));

const fromPubSub = (pubsub: PubSub.PubSub<LiveEvent>): FeedEventsShape => ({
  subscribe: PubSub.subscribe(pubsub),
  publish: (event) => PubSub.publish(pubsub, event).pipe(Effect.asVoid),
});

export class FeedEvents extends Context.Service<FeedEvents, FeedEventsShape>()("agent-feed/FeedEvents") {
  // One EventSource for the whole app, closed when the Layer's scope closes.
  static readonly layerBrowser = Layer.effect(
    FeedEvents,
    Effect.gen(function* () {
      const pubsub = yield* PubSub.unbounded<LiveEvent>();
      const source = yield* Effect.acquireRelease(
        Effect.sync(() => new EventSource(ApiPaths.events)),
        (source) => Effect.sync(() => source.close()),
      );
      let opened = false;
      source.addEventListener("open", () => {
        if (opened) Effect.runFork(PubSub.publish(pubsub, { type: "Reconnected" }));
        opened = true;
      });
      source.addEventListener("message", (message) => {
        const event = decodeEvent((message as { readonly data: string }).data);
        if (event._tag === "Some" && event.value.type === "notification.created") notifyInBackground(event.value.notification);
        if (event._tag === "Some") Effect.runFork(PubSub.publish(pubsub, event.value));
      });
      return fromPubSub(pubsub);
    }),
  );

  // No server: events only come from `publish`, as in the workbench.
  static readonly layerLocal = Layer.effect(
    FeedEvents,
    Effect.map(PubSub.unbounded<LiveEvent>(), fromPubSub),
  );
}
