import { Command, Component, UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { Pressable } from "@effect/ui-native/kit"
import { Effect, Schema } from "effect"

import {
  capabilities,
  defaultWeights,
  IntelligenceStatus,
  Preferences,
  weights,
  type Capability,
} from "../../src/shared/intelligence.ts"
import { FeedOrigin } from "../services/config.ts"
import { getIntelligence, saveIntelligence, testIntelligence } from "../services/extras.ts"
import { SelectPicker } from "../ui/Picker.ts"
import { ActionButton, colors, inputStyle, rowStyle } from "../ui/theme.ts"

const labels = {
  embeddings: "Search embeddings",
  synthesis: "Ask answers",
  extraction: "Fact extraction",
  summaries: "Summaries",
  semantic: "Semantic",
  keyword: "Keyword",
  relationships: "Relationships",
  recency: "Recency",
  projectRelevance: "Project relevance",
} as const

const Action = Schema.Literals(["refresh", "save", ...capabilities])
const samePreferences = Schema.toEquivalence(Preferences)

const Message = UiSchema.TaggedEnum({
  Toggle: {},
  Edit: { preferences: Preferences },
  Request: { action: Action, confirmed: Schema.optionalKey(Schema.Boolean) },
  CancelConfirm: {},
  Received: { status: IntelligenceStatus },
  Failed: { reason: Schema.String },
})

class RequestSettingsCmd extends Command.Service<RequestSettingsCmd>()("feed-native/RequestIntelligence", {
  args: { action: Action, preferences: Schema.NullOr(Preferences) },
  success: Message,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const base = yield* FeedOrigin
      return ({ action, preferences }) => {
        const eff =
          action === "refresh"
            ? getIntelligence(base)
            : action === "save" && preferences
              ? saveIntelligence(base, preferences)
              : preferences
                ? testIntelligence(base, action as Capability, preferences)
                : getIntelligence(base)
        return eff.pipe(
          Effect.match({
            onSuccess: (status) => Message.Received({ status }),
            onFailure: (e) => Message.Failed({ reason: e.reason }),
          }),
        )
      }
    }),
  )
}

const refreshState = { pending: "refresh" as const, error: "", notice: "", confirmAction: null, confirmText: "" }

export const IntelligenceSettings = Native.component({
  name: "IntelligenceSettings",
  props: Schema.Struct({}),
  model: Schema.Struct({
    open: Schema.Boolean,
    status: Schema.NullOr(IntelligenceStatus),
    draft: Schema.NullOr(Preferences),
    pending: Schema.NullOr(Action),
    confirmAction: Schema.NullOr(Action),
    confirmText: Schema.String,
    error: Schema.String,
    notice: Schema.String,
  }),
  message: Message,
})
  .make({
    init: () => ({
      open: false,
      status: null,
      draft: null,
      pending: null,
      confirmAction: null,
      confirmText: "",
      error: "",
      notice: "",
    }),
    update: {
      Toggle: ($) =>
        $.model.open || $.model.pending
          ? $.evolve({ open: !$.model.open })
          : $.evolve({ open: true, ...refreshState }).run(
              RequestSettingsCmd.make({ action: "refresh", preferences: null }),
            ),
      Edit: ($, { preferences }) =>
        $.evolve({
          draft: $.model.status && samePreferences(preferences, $.model.status.preferences) ? null : preferences,
          error: "",
          notice: "",
          confirmAction: null,
          confirmText: "",
        }),
      CancelConfirm: ($) => $.evolve({ confirmAction: null, confirmText: "" }),
      Request: ($, { action, confirmed }) => {
        const { pending, status, draft } = $.model
        if (pending) return $.model
        if (action === "refresh") {
          return $.evolve(refreshState).run(RequestSettingsCmd.make({ action: "refresh", preferences: null }))
        }
        if (!status) return $.model
        const preferences = draft ?? status.preferences
        const remote = capabilities.filter(
          (cap) =>
            (action === "save" || action === cap) &&
            status.providers.some((p) => p.name === preferences.intelligence[cap].provider && p.remote),
        )
        const targets = remote.map((cap) => `${labels[cap]} → ${preferences.intelligence[cap].provider}`).join("\n")
        if (targets && !confirmed) {
          const confirmText =
            action === "save"
              ? `These remote providers may receive private feed content:\n${targets}`
              : `Send a test request to this remote provider?\n${targets}`
          return $.evolve({ confirmAction: action, confirmText })
        }
        return $.evolve({ pending: action, error: "", notice: "", confirmAction: null, confirmText: "" }).run(
          RequestSettingsCmd.make({ action, preferences }),
        )
      },
      Received: ($, { status }) => {
        const action = $.model.pending
        const fallback =
          action === "save"
            ? "Settings saved."
            : action && action !== "refresh"
              ? `${labels[action]} tested.`
              : ""
        const tested = action && action !== "save" && action !== "refresh"
        const saved = tested && $.model.status ? $.model.status.preferences : status.preferences
        const draft = $.model.draft
        return $.evolve({
          status: { ...status, preferences: saved },
          draft: action === "save" || !draft || samePreferences(draft, saved) ? null : draft,
          pending: null,
          notice: status.notice || fallback,
        })
      },
      Failed: ($, { reason }) => $.evolve({ pending: null, error: reason }),
    },
    view: (h, { open, status, draft, pending, confirmAction, confirmText, error, notice }) => {
      const prefs = draft ?? status?.preferences
      const busy = pending !== null
      const invalidWeights = prefs && !prefs.retrieval.semantic && !prefs.retrieval.keyword
      const missingModel =
        prefs &&
        capabilities.some((cap) => {
          const choice = prefs.intelligence[cap]
          return choice.provider !== "off" && !choice.model.trim()
        })
      const blocked = busy || Boolean(invalidWeights) || Boolean(missingModel)

      return h.view
        .style({
          borderBottomWidth: 1,
          borderColor: colors.border,
          paddingHorizontal: 14,
          paddingVertical: 12,
          gap: 10,
        })
        .children(
          Pressable(h, {
            onPress: Message.Toggle(),
            props: { pressedStyle: { opacity: 0.7 } },
          })
            .style({ ...rowStyle, justifyContent: "space-between" })
            .children(
              h.text.style({ color: colors.ink, fontSize: 15, fontWeight: "700" }).children("Models & providers"),
              h.text
                .style({ color: draft ? colors.amber : colors.muted, fontSize: 12, fontWeight: "600" })
                .children(`${draft ? "Unsaved changes " : ""}${open ? "▴" : "▾"}`),
            ),
          open
            ? h.view.style({ gap: 12 }).children(
                h.view.style({ ...rowStyle, justifyContent: "space-between", gap: 8 }).children(
                  h.text
                    .style({ color: colors.muted, fontSize: 12, flex: 1 })
                    .children(
                      status
                        ? `${status.index.indexed} indexed · ${status.index.pending} pending · ${status.index.dimensions}d · ${status.background.pending} bg pending`
                        : pending
                          ? "Loading settings…"
                          : "Settings unavailable",
                    ),
                  ActionButton(h, {
                    label: pending === "refresh" ? "Refreshing…" : "Refresh",
                    variant: "secondary",
                    compact: true,
                    disabled: busy,
                    onPress: Message.Request({ action: "refresh" }),
                  }),
                ),
                status?.index.error
                  ? h.text.style({ color: colors.redSoft, fontSize: 12 }).children(`Index · ${status.index.error}`)
                  : null,
                status?.background.error
                  ? h.text
                      .style({ color: colors.redSoft, fontSize: 12 })
                      .children(`Background tasks · ${status.background.error}`)
                  : null,
                status && prefs
                  ? h.view
                      .style({
                        borderRadius: 14,
                        borderWidth: 1,
                        borderColor: colors.border,
                        backgroundColor: colors.surface,
                        paddingHorizontal: 12,
                      })
                      .children(
                        ...capabilities.map((cap, i) => {
                          const choice = prefs.intelligence[cap]
                          const providers = status.providers.filter((p) => p.capabilities.includes(cap))
                          const provider = providers.find((p) => p.name === choice.provider)
                          const edit = (name: string, model: string) =>
                            Message.Edit({
                              preferences: {
                                ...prefs,
                                intelligence: { ...prefs.intelligence, [cap]: { provider: name, model } },
                              },
                            })
                          return h.view
                            .key(cap)
                            .style({
                              paddingVertical: 12,
                              gap: 8,
                              ...(i > 0 ? { borderTopWidth: 1, borderColor: colors.border } : {}),
                            })
                            .children(
                              h.view.style({ ...rowStyle, justifyContent: "space-between" }).children(
                                h.text
                                  .style({ color: colors.ink, fontSize: 14, fontWeight: "700" })
                                  .children(labels[cap]),
                                provider
                                  ? ActionButton(h, {
                                      label: pending === cap ? "Testing…" : "Test",
                                      variant: "secondary",
                                      compact: true,
                                      disabled: blocked || !provider.authenticated,
                                      onPress: Message.Request({ action: cap }),
                                    })
                                  : null,
                              ),
                              SelectPicker(h, {
                                key: `int-prov-${cap}`,
                                props: {
                                  title: `${labels[cap]} provider`,
                                  value: choice.provider,
                                  disabled: busy,
                                  compact: true,
                                  options: [
                                    { value: "off", label: "Off" },
                                    ...providers.map((p) => ({
                                      value: p.name,
                                      label: `${p.name} · ${p.remote ? "Remote" : "Local"}`,
                                    })),
                                  ],
                                },
                                onEmit: {
                                  Selected: ({ value }) => {
                                    const saved = status.preferences.intelligence[cap]
                                    const type = providers.find((p) => p.name === value)?.type
                                    return edit(
                                      value,
                                      saved.provider === value
                                        ? saved.model
                                        : type === "transformers"
                                          ? "Xenova/all-MiniLM-L6-v2"
                                          : type === "ollama" && cap !== "embeddings"
                                            ? "auto"
                                            : "",
                                    )
                                  },
                                },
                              }),
                              provider
                                ? h.input
                                    .key(`int-model-${cap}`)
                                    .value(choice.model)
                                    .placeholder(
                                      provider.type === "transformers"
                                        ? "owner/model"
                                        : provider.type === "ollama" && cap !== "embeddings"
                                          ? "auto or model name"
                                          : "Model name",
                                    )
                                    .prop("placeholderTextColor", colors.muted)
                                    .prop("autoCapitalize", "none")
                                    .prop("editable", !busy)
                                    .style(inputStyle)
                                    .on("input", ({ value }) => edit(choice.provider, value))
                                : null,
                              (cap === "extraction" || cap === "summaries") && provider
                                ? h.text
                                    .style({ color: colors.muted, fontSize: 11 })
                                    .children("Indexes past and future completed threads for search.")
                                : null,
                              provider?.remote
                                ? h.text
                                    .style({ color: colors.amber, fontSize: 11 })
                                    .children("Remote provider may receive private feed content.")
                                : null,
                              provider && !provider.authenticated
                                ? h.text
                                    .style({ color: colors.redSoft, fontSize: 11 })
                                    .children("Missing provider credential on the server.")
                                : null,
                            )
                        }),
                      )
                  : null,
                prefs
                  ? h.view
                      .style({
                        borderRadius: 14,
                        borderWidth: 1,
                        borderColor: colors.border,
                        backgroundColor: colors.surface,
                        padding: 12,
                        gap: 10,
                      })
                      .children(
                        h.view.style({ ...rowStyle, justifyContent: "space-between" }).children(
                          h.text
                            .style({ color: colors.ink, fontSize: 14, fontWeight: "700" })
                            .children("Retrieval weights"),
                          ActionButton(h, {
                            label: "Reset weights",
                            variant: "secondary",
                            compact: true,
                            disabled: busy,
                            onPress: Message.Edit({ preferences: { ...prefs, retrieval: defaultWeights } }),
                          }),
                        ),
                        ...weights.map((key) => {
                          const currentVal = prefs.retrieval[key]
                          const step = (delta: number) =>
                            Message.Edit({
                              preferences: {
                                ...prefs,
                                retrieval: {
                                  ...prefs.retrieval,
                                  [key]: Math.max(0, Math.min(100, currentVal + delta)),
                                },
                              },
                            })
                          return h.view
                            .key(key)
                            .style({ gap: 4 })
                            .children(
                              h.view.style({ ...rowStyle, justifyContent: "space-between" }).children(
                                h.text.style({ color: colors.ink, fontSize: 13 }).children(labels[key]),
                                h.view.style({ ...rowStyle, gap: 6 }).children(
                                  ActionButton(h, {
                                    label: "-10",
                                    variant: "secondary",
                                    compact: true,
                                    disabled: busy || currentVal <= 0,
                                    onPress: step(-10),
                                  }),
                                  h.text
                                    .style({
                                      color: colors.ink,
                                      fontFamily: "Menlo",
                                      fontSize: 13,
                                      minWidth: 32,
                                      textAlign: "center",
                                    })
                                    .children(String(currentVal)),
                                  ActionButton(h, {
                                    label: "+10",
                                    variant: "secondary",
                                    compact: true,
                                    disabled: busy || currentVal >= 100,
                                    onPress: step(10),
                                  }),
                                ),
                              ),
                              h.view
                                .style({
                                  height: 5,
                                  borderRadius: 3,
                                  backgroundColor: colors.hover,
                                  overflow: "hidden",
                                })
                                .children(
                                  h.view.style({
                                    height: "100%",
                                    width: `${currentVal}%`,
                                    backgroundColor: colors.accent,
                                  }),
                                ),
                            )
                        }),
                      )
                  : null,
                invalidWeights
                  ? h.text
                      .style({ color: colors.redSoft, fontSize: 12 })
                      .children("Set semantic or keyword weight above zero.")
                  : null,
                missingModel
                  ? h.text
                      .style({ color: colors.muted, fontSize: 12 })
                      .children("Enter a model name for each enabled provider.")
                  : null,
                confirmAction
                  ? h.view
                      .style({
                        borderRadius: 12,
                        borderWidth: 1,
                        borderColor: colors.amber,
                        backgroundColor: colors.amberBg,
                        padding: 12,
                        gap: 8,
                      })
                      .children(
                        h.text.style({ color: colors.amberSoft, fontSize: 13, lineHeight: 18 }).children(confirmText),
                        h.view.style({ ...rowStyle, gap: 8, justifyContent: "flex-end" }).children(
                          ActionButton(h, {
                            label: "Cancel",
                            variant: "ghost",
                            compact: true,
                            onPress: Message.CancelConfirm(),
                          }),
                          ActionButton(h, {
                            label: "Confirm",
                            variant: "primary",
                            compact: true,
                            onPress: Message.Request({ action: confirmAction, confirmed: true }),
                          }),
                        ),
                      )
                  : null,
                error ? h.text.style({ color: colors.redSoft, fontSize: 13 }).children(error) : null,
                notice ? h.text.style({ color: colors.accent, fontSize: 13 }).children(notice) : null,
                prefs
                  ? h.view.style({ ...rowStyle, gap: 8, flexWrap: "wrap" }).children(
                      draft && status
                        ? ActionButton(h, {
                            label: "Discard changes",
                            variant: "secondary",
                            compact: true,
                            disabled: busy,
                            onPress: Message.Edit({ preferences: status.preferences }),
                          })
                        : null,
                      ActionButton(h, {
                        label: pending === "save" ? "Saving…" : "Save settings",
                        variant: "primary",
                        compact: true,
                        disabled: blocked || !draft,
                        onPress: Message.Request({ action: "save" }),
                      }),
                    )
                  : null,
              )
            : null,
        )
    },
  })
  .pipe(Component.provide(RequestSettingsCmd.layer))
