import { Effect, Ref, Stream } from "effect";

import type { FeedEvent } from "../domain/Feed.ts";
import type { FeedEventsShape, LiveEvent } from "../services/FeedEvents.ts";

// Subscribes before loading, so no event between the load and the first element is lost.
// Reducers must be idempotent: an event can describe a change the load already holds.
export const follow = <A, E, R>(
  events: FeedEventsShape,
  load: Effect.Effect<A, E, R>,
  step: (state: A, event: FeedEvent) => A,
  refetchOn: ReadonlyArray<LiveEvent["type"]> = [],
): Stream.Stream<A, E, R> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const subscription = yield* events.subscribe;
      const initial = yield* load;
      const state = yield* Ref.make(initial);
      const updates = Stream.fromSubscription(subscription).pipe(
        Stream.mapEffect((event) =>
          event.type === "Reconnected" || refetchOn.includes(event.type)
            ? load.pipe(
                Effect.flatMap((next) => Ref.setAndGet(state, next)),
                Effect.orElseSucceed(() => initial),
                Effect.flatMap(() => Ref.get(state)),
              )
            : Ref.updateAndGet(state, (current) => step(current, event)),
        ),
      );
      return Stream.concat(Stream.succeed(initial), updates);
    }),
  );
