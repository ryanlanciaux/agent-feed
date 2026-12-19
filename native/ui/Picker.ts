import { UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { Modal, Pressable, SafeArea } from "@effect/ui-native/kit"
import { Schema } from "effect"

import { colors, rowStyle } from "./theme.ts"

export const PickerOption = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
  detail: Schema.optionalKey(Schema.String),
})
export type PickerOption = typeof PickerOption.Type

const PickerMsg = UiSchema.TaggedEnum({
  Open: {},
  Close: {},
  Pick: { value: Schema.String },
})

const PickerEvents = UiSchema.TaggedEnum({
  Selected: { value: Schema.String },
})

export const SelectPicker = Native.component({
  name: "SelectPicker",
  props: Schema.Struct({
    label: Schema.optionalKey(Schema.String),
    title: Schema.String,
    value: Schema.String,
    placeholder: Schema.optionalKey(Schema.String),
    options: Schema.Array(PickerOption),
    disabled: Schema.optionalKey(Schema.Boolean),
    compact: Schema.optionalKey(Schema.Boolean),
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: PickerMsg,
  events: PickerEvents,
}).make({
  init: () => ({ open: false }),
  update: {
    Open: ($) => ($.props.disabled ? $.model : $.evolve({ open: true })),
    Close: ($) => $.evolve({ open: false }),
    Pick: ($, { value }) => $.evolve({ open: false }).emit(PickerEvents.Selected({ value })),
  },
  view: (h, model) => {
    const { label, title, value, placeholder, options, disabled, compact } = h.props
    const current = options.find((o) => o.value === value)
    const display = current?.label ?? (value || placeholder || "Select…")
    return h.view.style({ gap: 4 }).children(
      label
        ? h.text.style({ color: colors.muted, fontSize: 12, fontWeight: "600" }).children(label)
        : null,
      Pressable(h, {
        onPress: PickerMsg.Open(),
        props: { disabled: disabled ?? false, pressedStyle: { opacity: 0.7 } },
      })
        .style({
          ...rowStyle,
          justifyContent: "space-between",
          gap: 8,
          backgroundColor: colors.surface,
          borderWidth: 1,
          borderColor: colors.border,
          borderRadius: compact ? 10 : 12,
          paddingHorizontal: compact ? 10 : 12,
          paddingVertical: compact ? 7 : 10,
          opacity: disabled ? 0.5 : 1,
        })
        .children(
          h.text
            .style({ color: current || value ? colors.ink : colors.muted, fontSize: compact ? 13 : 15, flex: 1 })
            .prop("numberOfLines", 1)
            .children(display),
          h.text.style({ color: colors.muted, fontSize: 12 }).children("▾"),
        ),
      model.open &&
        Modal(h, {
          onRequestClose: PickerMsg.Close(),
          animationType: "slide",
        }).children(
          SafeArea(h).style({ flex: 1, backgroundColor: colors.bg }).children(
            h.view
              .style({
                ...rowStyle,
                justifyContent: "space-between",
                paddingHorizontal: 16,
                paddingVertical: 14,
                borderBottomWidth: 1,
                borderColor: colors.border,
              })
              .children(
                h.text.style({ color: colors.ink, fontSize: 17, fontWeight: "700" }).children(title),
                Pressable(h, { onPress: PickerMsg.Close(), props: { pressedStyle: { opacity: 0.6 } } })
                  .style({ paddingHorizontal: 10, paddingVertical: 6 })
                  .children(h.text.style({ color: colors.accent, fontSize: 15, fontWeight: "700" }).children("Done")),
              ),
            h.scroll.style({ flex: 1 }).children(
              ...options.map((opt) => {
                const active = opt.value === value
                return Pressable(h, {
                  onPress: PickerMsg.Pick({ value: opt.value }),
                  props: { pressedStyle: { backgroundColor: colors.hover } },
                })
                  .key(opt.value || "__empty__")
                  .style({
                    ...rowStyle,
                    justifyContent: "space-between",
                    paddingHorizontal: 16,
                    paddingVertical: 14,
                    borderBottomWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: active ? colors.accentBg : colors.bg,
                  })
                  .children(
                    h.view.style({ flex: 1, gap: 2 }).children(
                      h.text
                        .style({ color: active ? colors.accent : colors.ink, fontSize: 15, fontWeight: active ? "700" : "500" })
                        .children(opt.label),
                      opt.detail
                        ? h.text.style({ color: colors.muted, fontSize: 12 }).children(opt.detail)
                        : null,
                    ),
                    active
                      ? h.text.style({ color: colors.accent, fontSize: 16, fontWeight: "700" }).children("✓")
                      : null,
                  )
              }),
            ),
          ),
        ),
    )
  },
})
