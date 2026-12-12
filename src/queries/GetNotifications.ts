import { Query } from "@effect/ui";
import { Effect, Schema } from "effect";

import { FeedError, Notification, NotificationsTag, withAuthor } from "../domain/Feed.ts";
import { FeedApi } from "../services/FeedApi.ts";
import { FeedEvents } from "../services/FeedEvents.ts";
import { follow } from "./follow.ts";

export const NotificationsState = Schema.Struct({ mode: Schema.String, notifications: Schema.Array(Notification), unread: Schema.Number });
export type NotificationsState = typeof NotificationsState.Type;

export class GetNotifications extends Query.StreamService<GetNotifications>()("feed/GetNotifications", {
  success: NotificationsState,
  error: FeedError,
  tags: [NotificationsTag],
  idleTimeToLive: "10 minutes",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      const events = yield* FeedEvents;
      return () =>
        follow(events, api.notifications, (state, event): NotificationsState => {
          switch (event.type) {
            case "notifications.preference": return { ...state, mode: event.mode };
            case "notification.created":
              return state.notifications.some((n) => n.id === event.notification.id)
                ? { ...state, unread: event.unread }
                : { ...state, notifications: [event.notification, ...state.notifications], unread: event.unread };
            case "notifications.read":
              return event.unread === 0
                ? { ...state, notifications: state.notifications.map((n) => (n.read ? n : { ...n, read: true })), unread: 0 }
                : { ...state, unread: event.unread };
            case "author.updated":
              return {
                ...state,
                notifications: state.notifications.map((n) => ({ ...n, post: withAuthor(n.post, event.author) })),
              };
            default:
              return state;
          }
        });
    }),
  );
}
