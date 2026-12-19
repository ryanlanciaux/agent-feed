import { Command, Component, UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { Effect, Schema } from "effect"

import { FeedApi } from "../../src/services/FeedApi.ts"
import { ActionButton, colors, rowStyle } from "../ui/theme.ts"

const Message = UiSchema.TaggedEnum({
  Confirm: {},
  Cancel: {},
  Stop: {},
  Finished: {},
  Failed: { reason: Schema.String },
})

const target = { id: Schema.String, owner: Schema.String, rootId: Schema.String }

class StopCmd extends Command.Service<StopCmd>()("feed-native/StopWorker", {
  args: target,
  success: Message,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi
      return ({ id, rootId, owner }) =>
        api.stopWorker(id, rootId, owner).pipe(
          Effect.match({
            onSuccess: () => Message.Finished(),
            onFailure: (e) => Message.Failed({ reason: e.reason }),
          }),
        )
    }),
  )
}

export const StopWorker = Native.component({
  name: "StopWorker",
  props: Schema.Struct({ ...target, lane: Schema.String }),
  model: Schema.Struct({ confirming: Schema.Boolean, busy: Schema.Boolean, error: Schema.String }),
  message: Message,
})
  .make({
    init: () => ({ confirming: false, busy: false, error: "" }),
    update: {
      Confirm: ($) => $.evolve({ confirming: true, error: "" }),
      Cancel: ($) => $.evolve({ confirming: false }),
      Stop: ($) => $.evolve({ busy: true }).run(StopCmd.make($.props)),
      Finished: ($) => $.evolve({ busy: false, confirming: false }),
      Failed: ($, { reason }) => $.evolve({ busy: false, confirming: false, error: reason }),
    },
    view: (h, model) =>
      h.view.style({ gap: 6 }).children(
        model.confirming
          ? h.text
              .style({ color: colors.muted, fontSize: 12 })
              .children("The owner and other workers will continue.")
          : null,
        h.view.style({ ...rowStyle, gap: 8, flexWrap: "wrap" }).children(
          ActionButton(h, {
            label: `${model.confirming ? "Confirm stop" : "Stop"} ${h.props.lane} · ${h.props.id}`,
            variant: "danger",
            compact: true,
            disabled: model.busy,
            onPress: model.confirming ? Message.Stop() : Message.Confirm(),
          }),
          model.confirming
            ? ActionButton(h, {
                label: "Cancel",
                variant: "ghost",
                compact: true,
                disabled: model.busy,
                onPress: Message.Cancel(),
              })
            : null,
        ),
        model.error ? h.text.style({ color: colors.redSoft, fontSize: 12 }).children(model.error) : null,
      ),
  })
  .pipe(Component.provide(StopCmd.layer))
