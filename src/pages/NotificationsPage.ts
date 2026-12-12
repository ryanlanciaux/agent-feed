import { Command, Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import { NotificationRow } from "../components/NotificationRow.ts";
import { ErrorNotice, LoadingRows, PageHeader } from "../components/PageHeader.ts";
import { NotificationsTag } from "../domain/Feed.ts";
import { GetNotifications } from "../queries/GetNotifications.ts";
import { desktopEnabled, toggleDesktop } from "../services/alerts.ts";
import { FeedApi } from "../services/FeedApi.ts";

export const NotificationsPageMessage = UiSchema.TaggedEnum({
  Desktop: {}, Permission: { enabled: Schema.Boolean },
  ChangedNotifications: {},
  SetAlerts: { mode: Schema.String }, Saved: {}, AlertError: { reason: Schema.String },
  SucceededMarkNotificationsRead: { unread: Schema.Number },
  FailedMarkNotificationsRead: { reason: Schema.String },
});

class Desktop extends Command.Service<Desktop>()("feed/Desktop", {
  args: {}, success: NotificationsPageMessage, mode: "queue",
}) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.tryPromise(toggleDesktop).pipe(Effect.match({
    onSuccess: enabled => NotificationsPageMessage.Permission({ enabled }),
    onFailure: () => NotificationsPageMessage.AlertError({ reason: "Allow notifications for this site in browser settings." }),
  }))));
}

class SetAlerts extends Command.Service<SetAlerts>()("feed/SetAlerts", {
  args: { mode: Schema.String }, success: NotificationsPageMessage, mode: "queue",
}) {
  static readonly layer = this.toLayer(Effect.gen(function* () {
    const api = yield* FeedApi;
    return ({ mode }) => api.setAlerts(mode).pipe(Effect.match({
      onSuccess: () => NotificationsPageMessage.Saved(),
      onFailure: e => NotificationsPageMessage.AlertError({ reason: e.reason }),
    }));
  }));
}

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
  model: Schema.Struct({ desktop: Schema.Boolean, error: Schema.String, seenUnread: Schema.Array(Schema.String) }),
  message: NotificationsPageMessage,
  queries: {
    notifications: {
      query: GetNotifications,
      args: () => ({}),
      onChange: () => NotificationsPageMessage.ChangedNotifications(),
    },
  },
}).make({
  init: () => ({ desktop: desktopEnabled(), error: "", seenUnread: [] }),
  update: {
    Desktop: $ => $.evolve({ error: "" }).run(Desktop.make({})),
    Permission: ($, { enabled }) => $.evolve({ desktop: enabled }),
    SetAlerts: ($, { mode }) => $.evolve({ error: "" }).run(SetAlerts.make({ mode })),
    Saved: $ => $.model,
    AlertError: ($, { reason }) => $.evolve({ error: reason }),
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
      AsyncResult.isSuccess(h.queries.notifications) && h.label.class("flex items-center justify-between gap-2 border-b border-border p-4 text-sm").children(
        "Notify me",
        h.select.class("max-w-[72%] rounded-lg bg-hover p-2").attr("aria-label", "Notify me")
          .prop("value", h.queries.notifications.value.mode)
          .on("change", ({ value }) => NotificationsPageMessage.SetAlerts({ mode: value })).children(
            h.option.attr("value", "all").children("All replies and mentions"),
            h.option.attr("value", "important").children("Results, mentions and issues"),
            h.option.attr("value", "action").children("Questions and failures only"),
            h.option.attr("value", "off").children("Off"))),
      typeof Notification !== "undefined" && globalThis.isSecureContext &&
        h.button.class("px-4 py-2 text-sm font-semibold text-accent").attr("type", "button")
          .on("click", NotificationsPageMessage.Desktop()).children(model.desktop ? "Disable browser alerts" : "Enable browser alerts for background tabs"),
      model.error && h.p.attr("role", "alert").children(model.error),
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
  Component.provide([Desktop.layer, SetAlerts.layer, GetNotifications.layer, MarkNotificationsRead.layer]),
);
