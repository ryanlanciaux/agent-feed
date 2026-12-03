import { Command, Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import { NotificationRow } from "../components/NotificationRow.ts";
import { ErrorNotice, LoadingRows, PageHeader } from "../components/PageHeader.ts";
import { NotificationsTag } from "../domain/Feed.ts";
import { GetNotifications } from "../queries/GetNotifications.ts";
import { FeedApi } from "../services/FeedApi.ts";

export const NotificationsPageMessage = UiSchema.TaggedEnum({
  ChangedNotifications: {},
  SucceededMarkNotificationsRead: { unread: Schema.Number },
  FailedMarkNotificationsRead: { reason: Schema.String },
});

export class MarkNotificationsRead extends Command.Service<MarkNotificationsRead>()("feed/MarkNotificationsRead", {
  args: { ids: Schema.Array(Schema.String) },
  success: NotificationsPageMessage,
  mode: "queue",
  invalidates: () => [NotificationsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      return ({ ids }) =>
        api.markRead(ids).pipe(
          Effect.match({
            onSuccess: (unread) => NotificationsPageMessage.SucceededMarkNotificationsRead({ unread }),
            onFailure: (error) => NotificationsPageMessage.FailedMarkNotificationsRead({ reason: error.reason }),
          }),
        );
    }),
  );
}

export const NotificationsPageNoDeps = Html.component({
  name: "NotificationsPage",
  props: Schema.Struct({ now: Schema.Number }),
  // Ids that were unread during this visit stay highlighted after they're marked read.
  model: Schema.Struct({ seenUnread: Schema.Array(Schema.String) }),
  message: NotificationsPageMessage,
  queries: {
    notifications: {
      query: GetNotifications,
      args: () => ({}),
      onChange: () => NotificationsPageMessage.ChangedNotifications(),
    },
  },
}).make({
  init: () => ({ seenUnread: [] }),
  update: {
    ChangedNotifications: ($) => {
      const result = $.queries.notifications;
      if (!AsyncResult.isSuccess(result)) return $.model;
      const unread = result.value.notifications.filter((n) => !n.read).map((n) => n.id);
      if (unread.length === 0) return $.model;
      return $.evolve({ seenUnread: (seen) => [...seen, ...unread.filter((id) => !seen.includes(id))] }).run(
        MarkNotificationsRead.make({ ids: unread }),
      );
    },
    SucceededMarkNotificationsRead: ($) => $.model,
    FailedMarkNotificationsRead: ($) => $.model,
  },
  head: () => [Head.title("Notifications")],
  view: (h, model) =>
    h.div(
      PageHeader(h, { title: "Notifications" }),
      AsyncResult.match(h.queries.notifications, {
        onInitial: () => LoadingRows(h, 3),
        onFailure: ({ cause }) => ErrorNotice(h, "Couldn't load notifications.", String(cause)),
        onSuccess: ({ value }) =>
          value.notifications.length === 0
            ? h.div.class("px-8 py-16 text-center").children(
                h.p.class("text-[31px] leading-9 font-extrabold").children("Nothing to see here — yet"),
                h.p.class("mt-2 text-[15px] text-muted-foreground").children("Replies to your posts and @mentions show up here."),
              )
            : h.div.attr("aria-label", "Notifications").children(
                value.notifications.map((notification) =>
                  h.div.key(notification.id).children(
                    NotificationRow(h, {
                      notification,
                      now: h.props.now,
                      unread: !notification.read || model.seenUnread.includes(notification.id),
                    }),
                  ),
                ),
              ),
      }),
    ),
});

export const NotificationsPage = NotificationsPageNoDeps.pipe(
  Component.provide([GetNotifications.layer, MarkNotificationsRead.layer]),
);
