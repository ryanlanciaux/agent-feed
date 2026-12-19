import { Command, Component, UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { Effect, Schema } from "effect"

import { FeedApi } from "../../src/services/FeedApi.ts"
import { Target } from "../../src/shared/controls.ts"
import { ActionButton, colors, inputStyle, rowStyle } from "../ui/theme.ts"

const Msg = UiSchema.TaggedEnum({
  Select: { action: Schema.String },
  Change: { note: Schema.String },
  Submit: {},
  Sent: {},
  Failed: { reason: Schema.String },
})

class SendControl extends Command.Service<SendControl>()("feed-native/SendControl", {
  args: { parentId: Schema.String, body: Schema.String },
  success: Msg,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi
      return (args) =>
        api.createPost(args).pipe(
          Effect.match({
            onSuccess: () => Msg.Sent(),
            onFailure: (e) => Msg.Failed({ reason: e.reason }),
          }),
        )
    }),
  )
}

const labels: Record<string, string> = {
  pause: "Pause",
  resume: "Resume",
  stop: "Stop",
  steer: "Steer",
  hold: "Pause next steps",
  release: "Resume plan",
}

export const RunControls = Native.component({
  name: "RunControls",
  props: Target,
  model: Schema.Struct({ action: Schema.String, note: Schema.String, busy: Schema.Boolean, error: Schema.String }),
  message: Msg,
})
  .make({
    init: () => ({ action: "", note: "", busy: false, error: "" }),
    update: {
      Select: ($, { action }) => $.evolve({ action, error: "" }),
      Change: ($, { note }) => $.evolve({ note }),
      Submit: ($) =>
        $.model.busy || !$.model.action || ($.model.action === "steer" && !$.model.note.trim())
          ? $.model
          : $.evolve({ busy: true }).run(
              SendControl.make({
                parentId: $.props.parentId,
                body: `/${$.model.action} @${$.props.handle}` + ($.model.action === "steer" ? " " + $.model.note.trim() : ""),
              }),
            ),
      Sent: ($) => $.evolve({ action: "", busy: false, note: "" }),
      Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    },
    view: (h, model) => {
      const { handle, kind } = h.props
      const actions =
        kind === "plan"
          ? ["hold"]
          : kind === "held"
            ? ["release"]
            : kind === "paused"
              ? ["resume"]
              : kind === "message"
                ? ["steer"]
                : ["steer", "pause", "stop"]
      const steer = model.action === "steer"
      return h.view
        .style({
          marginHorizontal: 14,
          marginBottom: 10,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface,
          padding: 12,
          gap: 8,
        })
        .children(
          h.view.style({ ...rowStyle, flexWrap: "wrap", gap: 8 }).children(
            h.text
              .style({ color: colors.ink, fontSize: 14, fontWeight: "700", flex: 1 })
              .children(kind === "plan" || kind === "held" ? "Plan" : `@${handle}`),
            ...(!model.action
              ? actions.map((action) =>
                  ActionButton(h, {
                    key: action,
                    label: labels[action] ?? action,
                    variant: action === "stop" ? "danger" : "secondary",
                    compact: true,
                    onPress: Msg.Select({ action }),
                  }),
                )
              : []),
          ),
          model.action
            ? h.view.style({ gap: 8 }).children(
                steer
                  ? h.input
                      .key(`run-steer-${handle}`)
                      .value(model.note)
                      .placeholder("What should change?")
                      .prop("placeholderTextColor", colors.muted)
                      .prop("multiline", true)
                      .style({ ...inputStyle, minHeight: 64 })
                      .on("input", ({ value }) => Msg.Change({ note: value }))
                  : null,
                h.text
                  .style({ color: colors.muted, fontSize: 12, lineHeight: 17 })
                  .children(
                    steer
                      ? kind === "turn"
                        ? "Interrupt and continue with this direction."
                        : "The agent may pick this up on its next turn."
                      : model.action === "hold"
                        ? "Active steps will finish. New steps will wait."
                        : model.action === "resume" || model.action === "release"
                          ? "Continue from the thread and existing changes."
                          : "Interrupt this turn. Existing changes stay in place. Separate workers keep running.",
                  ),
                h.view.style({ ...rowStyle, justifyContent: "flex-end", gap: 8 }).children(
                  ActionButton(h, {
                    label: "Cancel",
                    variant: "ghost",
                    compact: true,
                    disabled: model.busy,
                    onPress: Msg.Select({ action: "" }),
                  }),
                  ActionButton(h, {
                    label: steer ? "Send direction" : (labels[model.action] ?? model.action),
                    variant: model.action === "stop" ? "danger" : "primary",
                    compact: true,
                    disabled: model.busy || (steer && !model.note.trim()),
                    onPress: Msg.Submit(),
                  }),
                ),
              )
            : null,
          model.error ? h.text.style({ color: colors.redSoft, fontSize: 12 }).children(model.error) : null,
        )
    },
  })
  .pipe(Component.provide(SendControl.layer))
