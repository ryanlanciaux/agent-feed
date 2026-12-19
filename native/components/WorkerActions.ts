import { Command, Component, UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"

import { GetFeed } from "../../src/queries/GetFeed.ts"
import { FeedApi } from "../../src/services/FeedApi.ts"
import { ActionButton, colors, inputStyle, rowStyle } from "../ui/theme.ts"
import { StopWorker } from "./StopWorker.ts"

const Message = UiSchema.TaggedEnum({
  Open: {},
  Cancel: {},
  Change: { note: Schema.String },
  Submit: { rootId: Schema.String },
  Queued: {},
  Failed: { reason: Schema.String },
})

class SteerCmd extends Command.Service<SteerCmd>()("feed-native/SteerWorker", {
  args: { id: Schema.String, rootId: Schema.String, owner: Schema.String, note: Schema.String },
  success: Message,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi
      return ({ id, rootId, owner, note }) =>
        api.steerWorker(id, rootId, owner, note).pipe(
          Effect.match({
            onSuccess: () => Message.Queued(),
            onFailure: (e) => Message.Failed({ reason: e.reason }),
          }),
        )
    }),
  )
}

export const WorkerActions = Native.component({
  name: "WorkerActions",
  props: Schema.Struct({ id: Schema.String, owner: Schema.String, lane: Schema.String }),
  queries: { feed: { query: GetFeed, args: () => ({}) } },
  model: Schema.Struct({
    open: Schema.Boolean,
    busy: Schema.Boolean,
    queued: Schema.Boolean,
    note: Schema.String,
    error: Schema.String,
  }),
  message: Message,
})
  .make({
    init: () => ({ open: false, busy: false, queued: false, note: "", error: "" }),
    update: {
      Open: ($) => $.evolve({ open: true, queued: false }),
      Cancel: ($) => $.evolve({ open: false, note: "", error: "" }),
      Change: ($, { note }) => $.evolve({ note }),
      Submit: ($, { rootId }) => {
        const { id, owner } = $.props
        const note = $.model.note.trim()
        if ($.model.busy || !note) return $.model
        return $.evolve({ busy: true, error: "" }).run(SteerCmd.make({ id, owner, rootId, note }))
      },
      Queued: ($) => $.evolve({ busy: false, open: false, queued: true, note: "" }),
      Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    },
    view: (h, model) => {
      const { id, owner, lane } = h.props
      const row = AsyncResult.isSuccess(h.queries.feed)
        ? h.queries.feed.value.find((r) =>
            r.activity.workers.some((w) => w.id === id && w.owner === owner && w.status === "running"),
          )
        : undefined
      if (!row) return h.view
      if (model.open) {
        return h.view.style({ marginTop: 8, gap: 8 }).children(
          h.input
            .key(`steer-${id}`)
            .value(model.note)
            .placeholder("What should this worker do next?")
            .prop("placeholderTextColor", colors.muted)
            .prop("multiline", true)
            .prop("editable", !model.busy)
            .style({ ...inputStyle, minHeight: 64 })
            .on("input", ({ value }) => Message.Change({ note: value })),
          h.text
            .style({ color: colors.muted, fontSize: 12 })
            .children("This worker will follow up after its current turn."),
          model.error ? h.text.style({ color: colors.redSoft, fontSize: 12 }).children(model.error) : null,
          h.view.style({ ...rowStyle, justifyContent: "flex-end", gap: 8 }).children(
            ActionButton(h, {
              label: "Cancel",
              variant: "ghost",
              compact: true,
              disabled: model.busy,
              onPress: Message.Cancel(),
            }),
            ActionButton(h, {
              label: model.busy ? "Queuing…" : "Queue direction",
              variant: "primary",
              compact: true,
              disabled: model.busy || !model.note.trim(),
              onPress: Message.Submit({ rootId: row.post.rootId }),
            }),
          ),
        )
      }
      return h.view.style({ marginTop: 6, gap: 6 }).children(
        h.view.style({ ...rowStyle, gap: 8, flexWrap: "wrap" }).children(
          ActionButton(h, {
            label: "Steer",
            variant: "secondary",
            compact: true,
            onPress: Message.Open(),
          }),
          StopWorker(h, { key: `stop-${id}`, props: { id, owner, lane, rootId: row.post.rootId } }),
        ),
        model.queued
          ? h.text.style({ color: colors.accent, fontSize: 12 }).children("Direction queued for the next turn.")
          : null,
      )
    },
  })
  .pipe(Component.provide(SteerCmd.layer))
