import { UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { Pressable } from "@effect/ui-native/kit"
import { Schema } from "effect"

import { AgentKind, ModelsCatalog } from "../../src/shared/agents.ts"
import { SelectPicker } from "../ui/Picker.ts"
import { colors, inputStyle } from "../ui/theme.ts"

const Msg = UiSchema.TaggedEnum({
  ToggleCustom: {},
  Changed: { value: Schema.String },
})

const Events = UiSchema.TaggedEnum({
  Changed: { value: Schema.String },
})

export const ModelPicker = Native.component({
  name: "ModelPicker",
  props: Schema.Struct({
    name: Schema.String,
    value: Schema.String,
    kind: AgentKind,
    catalog: ModelsCatalog,
    disabled: Schema.optionalKey(Schema.Boolean),
  }),
  model: Schema.Struct({ customOpen: Schema.Boolean }),
  message: Msg,
  events: Events,
}).make({
  init: () => ({ customOpen: false }),
  update: {
    ToggleCustom: ($) => $.evolve({ customOpen: !$.model.customOpen }),
    Changed: ($, { value }) => $.emit(Events.Changed({ value })),
  },
  view: (h, model) => {
    const { value, kind, catalog, disabled } = h.props
    const options = catalog[kind]
    const known = options.some((option) => option.id === value)
    const source = catalog.sources?.[kind]
    const pickerOptions = [
      ...(!known ? [{ value, label: value || "Choose a model" }] : []),
      ...options.map((m) => ({ value: m.id, label: m.label })),
    ]

    return h.view.style({ gap: 6 }).children(
      SelectPicker(h, {
        key: `mp-${h.props.name}-${kind}`,
        props: {
          label: "Model",
          title: `Select ${kind} model`,
          value,
          placeholder: "Choose a model",
          disabled: disabled ?? false,
          options: pickerOptions,
        },
        onEmit: {
          Selected: ({ value: next }) => Msg.Changed({ value: next }),
        },
      }),
      h.text.style({ color: colors.muted, fontSize: 12 }).children(source ?? "Checking installed models…"),
      kind === "grok" && catalog.grokLoginRequired
        ? h.text.style({ color: colors.amber, fontSize: 12 }).children("Sign in on the host with grok login.")
        : null,
      !known && Boolean(value) && source
        ? h.text.style({ color: colors.amber, fontSize: 12 }).children("Unlisted ID · check your host's model guard.")
        : null,
      Pressable(h, {
        onPress: Msg.ToggleCustom(),
        props: { pressedStyle: { opacity: 0.7 } },
      })
        .style({ paddingVertical: 4 })
        .children(
          h.text
            .style({ color: colors.accent, fontSize: 12, fontWeight: "700" })
            .children(`${model.customOpen ? "▾" : "▸"} Custom model ID`),
        ),
      model.customOpen
        ? h.view.style({ gap: 6 }).children(
            h.input
              .key(`mp-custom-${h.props.name}`)
              .value(value)
              .placeholder("Exact model ID")
              .prop("placeholderTextColor", colors.muted)
              .prop("autoCapitalize", "none")
              .prop("editable", !(disabled ?? false))
              .style({ ...inputStyle, fontFamily: "Menlo", fontSize: 13 })
              .on("input", ({ value: next }) => Msg.Changed({ value: next })),
            h.text
              .style({ color: colors.muted, fontSize: 11, lineHeight: 16 })
              .children(
                `To allow an unlisted model, add FEED_EXTRA_MODELS=${kind}:model-id to .env and restart. External guard rules still apply.`,
              ),
          )
        : null,
    )
  },
})
