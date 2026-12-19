import { Command, Router, UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { Pressable } from "@effect/ui-native/kit"
import { Schema } from "effect"

import { RefreshAll } from "../services/sse.ts"
import { colors, rowStyle } from "../ui/theme.ts"
import { RunningStatus } from "./RunningStatus.ts"

const HeaderMsg = UiSchema.TaggedEnum({
  Back: {},
  Refresh: {},
})

export const PageHeader = Native.component({
  name: "PageHeader",
  props: Schema.Struct({
    title: Schema.String,
    subtitle: Schema.optionalKey(Schema.String),
    back: Schema.optionalKey(Schema.Boolean),
  }),
  model: Schema.Struct({}),
  message: HeaderMsg,
}).make({
  init: () => ({}),
  update: {
    Back: ($) => $.run(Router.Back.make({}).pipe(Command.asNoop)),
    Refresh: ($) => $.run(RefreshAll.make({}).pipe(Command.asNoop)),
  },
  view: (h) =>
    h.view
      .style({
        ...rowStyle,
        minHeight: 54,
        gap: 10,
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderBottomWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.bg,
      })
      .children(
        h.props.back
          ? Pressable(h, {
              onPress: HeaderMsg.Back(),
              props: { pressedStyle: { opacity: 0.6 } },
            })
              .style({
                width: 34,
                height: 34,
                borderRadius: 17,
                backgroundColor: colors.surfaceAlt,
                alignItems: "center",
                justifyContent: "center",
              })
              .children(h.text.style({ color: colors.ink, fontSize: 18, fontWeight: "700" }).children("‹"))
          : null,
        h.view.style({ flex: 1, gap: 1 }).children(
          h.text
            .style({ color: colors.ink, fontSize: 19, fontWeight: "800" })
            .prop("numberOfLines", 1)
            .children(h.props.title),
          h.props.subtitle
            ? h.text
                .style({ color: colors.muted, fontSize: 12 })
                .prop("numberOfLines", 1)
                .children(h.props.subtitle)
            : null,
        ),
        Pressable(h, {
          onPress: HeaderMsg.Refresh(),
          props: { pressedStyle: { opacity: 0.6 } },
        })
          .style({
            width: 32,
            height: 32,
            borderRadius: 16,
            backgroundColor: colors.surfaceAlt,
            alignItems: "center",
            justifyContent: "center",
          })
          .children(h.text.style({ color: colors.muted, fontSize: 15, fontWeight: "700" }).children("↻")),
        RunningStatus(h, { key: "running-status" }),
      ),
})
