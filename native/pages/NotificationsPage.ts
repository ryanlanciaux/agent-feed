import { Command, Component, UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { RefreshControl } from "@effect/ui-native/kit"
import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"

import { NotificationsTag } from "../../src/domain/Feed.ts"
import { GetNotifications } from "../../src/queries/GetNotifications.ts"
import { FeedApi } from "../../src/services/FeedApi.ts"
import { NotificationRowView } from "../components/NotificationRow.ts"
import { PageHeader } from "../components/PageHeader.ts"
import { RefreshAll } from "../services/sse.ts"
import { SelectPicker } from "../ui/Picker.ts"
import { colors, ErrorNoticeView, LoadingRowsView, rowStyle } from "../ui/theme.ts"

const Msg = UiSchema.TaggedEnum({
  ChangedNotifications: {},
  SetAlerts: { mode: Schema.String },
  Saved: {},
  AlertError: { reason: Schema.String },
  SucceededMarkRead: { unread: Schema.Number },
  FailedMarkRead: { reason: Schema.String },
  PullRefresh: {},
})

class SetAlertsCmd extends Command.Service<SetAlertsCmd>()("feed-native/SetAlerts", {
  args: { mode: Schema.String },
  success: Msg,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi
      return ({ mode }) =>
        api.setAlerts(mode).pipe(
          Effect.match({
            onSuccess: () => Msg.Saved(),
            onFailure: (e) => Msg.AlertError({ reason: e.reason }),
          }),
        )
    }),
  )
}

class MarkReadCmd extends Command.Service<MarkReadCmd>()("feed-native/MarkNotificationsRead", {
  args: { ids: Schema.Array(Schema.String) },
  success: Msg,
  mode: "queue",
  invalidates: () => [NotificationsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi
      return ({ ids }) =>
        api.markRead(ids).pipe(
          Effect.match({
            onSuccess: (unread) => Msg.SucceededMarkRead({ unread }),
            onFailure: (error) => Msg.FailedMarkRead({ reason: error.reason }),
          }),
        )
    }),
  )
}

const alertOptions = [
  { value: "all", label: "All replies and mentions" },
  { value: "important", label: "Results, mentions and issues" },
  { value: "action", label: "Questions and failures only" },
  { value: "off", label: "Off" },
]

export const NotificationsPage = Native.component({
  name: "NotificationsPage",
  props: Schema.Struct({ now: Schema.Number }),
  model: Schema.Struct({ error: Schema.String, seenUnread: Schema.Array(Schema.String) }),
  message: Msg,
  queries: {
    notifications: {
      query: GetNotifications,
      args: () => ({}),
      onChange: () => Msg.ChangedNotifications(),
    },
  },
})
  .make({
    init: () => ({ error: "", seenUnread: [] }),
    update: {
      SetAlerts: ($, { mode }) => $.evolve({ error: "" }).run(SetAlertsCmd.make({ mode })),
      Saved: ($) => $.model,
      AlertError: ($, { reason }) => $.evolve({ error: reason }),
      PullRefresh: ($) => $.run(RefreshAll.make({}).pipe(Command.asNoop)),
      ChangedNotifications: ($) => {
        const result = $.queries.notifications
        if (!AsyncResult.isSuccess(result)) return $.model
        const unread = result.value.notifications.filter((n) => !n.read).map((n) => n.id)
        if (unread.length === 0) return $.model
        return $.evolve({
          seenUnread: (seen) => [...seen, ...unread.filter((id) => !seen.includes(id))],
        }).run(MarkReadCmd.make({ ids: unread }))
      },
      SucceededMarkRead: ($) => $.model,
      FailedMarkRead: ($) => $.model,
    },
    view: (h, model) =>
      h.view.style({ flex: 1, backgroundColor: colors.bg }).children(
        PageHeader(h, { key: "notif-header", props: { title: "Notifications" } }),
        h.scroll.style({ flex: 1 }).children(
          RefreshControl(h)
            .refreshing(AsyncResult.isWaiting(h.queries.notifications))
            .style({ tintColor: colors.accent })
            .on("refresh", Msg.PullRefresh()),
          AsyncResult.isSuccess(h.queries.notifications)
            ? h.view
                .style({
                  ...rowStyle,
                  justifyContent: "space-between",
                  gap: 12,
                  borderBottomWidth: 1,
                  borderColor: colors.border,
                  paddingHorizontal: 14,
                  paddingVertical: 12,
                })
                .children(
                  h.text.style({ color: colors.ink, fontSize: 14, fontWeight: "600" }).children("Notify me"),
                  h.view.style({ flex: 1, maxWidth: 240 }).children(
                    SelectPicker(h, {
                      key: "alert-mode",
                      props: {
                        title: "Notify me",
                        value: h.queries.notifications.value.mode,
                        compact: true,
                        options: alertOptions,
                      },
                      onEmit: {
                        Selected: ({ value }) => Msg.SetAlerts({ mode: value }),
                      },
                    }),
                  ),
                )
            : null,
          model.error ? ErrorNoticeView(h, "Notification setting failed", model.error) : null,
          AsyncResult.match(h.queries.notifications, {
            onInitial: () => LoadingRowsView(h, "Loading notifications…"),
            onFailure: ({ cause }) => ErrorNoticeView(h, "Couldn't load notifications.", String(cause)),
            onSuccess: ({ value }) =>
              value.notifications.length === 0
                ? h.view.style({ paddingHorizontal: 28, paddingVertical: 56, alignItems: "center", gap: 8 }).children(
                    h.text
                      .style({ color: colors.ink, fontSize: 22, fontWeight: "800", textAlign: "center" })
                      .children("Nothing to see here — yet"),
                    h.text
                      .style({ color: colors.muted, fontSize: 14, textAlign: "center" })
                      .children("Replies to your posts and @mentions show up here."),
                  )
                : h.view.style({ paddingBottom: 80 }).children(
                    ...value.notifications.map((notification) =>
                      NotificationRowView(h, {
                        notification,
                        now: h.props.now,
                        unread: !notification.read || model.seenUnread.includes(notification.id),
                      }),
                    ),
                  ),
          }),
        ),
      ),
  })
  .pipe(Component.provide(Layer.mergeAll(SetAlertsCmd.layer, MarkReadCmd.layer)))
