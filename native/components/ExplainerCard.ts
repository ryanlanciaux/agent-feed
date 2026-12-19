import { UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { Modal, Pressable, SafeArea } from "@effect/ui-native/kit"
import { Schema } from "effect"

import { MarkWalkthroughSeen } from "../../src/queries/Walkthroughs.ts"
import { Explainer, type ExplainerKind, type ExplainerStepStatus } from "../../src/shared/explainer.ts"
import { ActionButton, colors, PillBadge, rowStyle } from "../ui/theme.ts"
import { svgDataHtmlUri, WebEmbed } from "../ui/WebEmbed.ts"

const ExplainerMessage = UiSchema.TaggedEnum({
  ToggledExpanded: {},
  FullScreen: { open: Schema.Boolean },
  SelectedStep: { index: Schema.Number },
})

const kindBadge: Record<ExplainerKind, { label: string; bg: string; fg: string }> = {
  architecture: { label: "Architecture", bg: colors.purpleBg, fg: colors.purple },
  walkthrough: { label: "Walkthrough", bg: colors.accentBg, fg: colors.accent },
  diff: { label: "Diff", bg: colors.emeraldBg, fg: colors.emeraldSoft },
  investigation: { label: "Investigation", bg: colors.orangeBg, fg: colors.orange },
  plan: { label: "Plan", bg: colors.pinkBg, fg: colors.pink },
}

const stepDotColor: Record<ExplainerStepStatus, string> = {
  done: colors.emerald,
  changed: colors.orange,
  added: colors.accent,
  note: colors.muted,
}

export const ExplainerCard = Native.component({
  name: "ExplainerCard",
  props: Schema.Struct({
    explainer: Explainer,
    embedded: Schema.optionalKey(Schema.Boolean),
    defaultExpanded: Schema.optionalKey(Schema.Boolean),
  }),
  model: Schema.Struct({
    expanded: Schema.Boolean,
    full: Schema.Boolean,
    activeStep: Schema.Number,
  }),
  message: ExplainerMessage,
}).make({
  init: ($) => {
    const model = { expanded: $.props.defaultExpanded === true, activeStep: 0, full: false }
    const item = $.props.explainer
    return !$.props.embedded && model.expanded && item.kind === "walkthrough" && item.steps?.[0]?.svg
      ? $.set(model).run(MarkWalkthroughSeen.make({ id: item.id }))
      : model
  },
  update: {
    FullScreen: ($, { open }) => $.evolve({ full: open }),
    ToggledExpanded: ($) => {
      const item = $.props.explainer
      const next = $.evolve({ expanded: !$.model.expanded })
      return !$.props.embedded && !$.model.expanded && item.kind === "walkthrough" && item.steps?.[0]?.svg
        ? next.run(MarkWalkthroughSeen.make({ id: item.id }))
        : next
    },
    SelectedStep: ($, { index }) => $.evolve({ activeStep: index, expanded: true }),
  },
  view: (h, model) => {
    const exp = h.props.explainer
    const badge = kindBadge[exp.kind]
    const stats = exp.stats
    const steps = exp.steps ?? []
    const current = steps[model.activeStep]
    const overview = steps.filter((step) => step.svg && step.status !== "note").at(-1)
    const hasDetails = steps.length > 0 || exp.sections.length > 0 || Boolean(exp.diagram)

    const renderSvgPlayer = (full: boolean) => {
      if (!current?.svg) return null
      return h.view.style({ gap: 10, ...(full ? { flex: 1 } : {}) }).children(
        h.view.style({ ...rowStyle, justifyContent: "space-between" }).children(
          h.text
            .style({ color: colors.muted, fontSize: 13, fontWeight: "600" })
            .children(`Step ${model.activeStep + 1} of ${steps.length}`),
          ActionButton(h, {
            label: full ? "Close" : "Enlarge",
            variant: "ghost",
            compact: true,
            onPress: ExplainerMessage.FullScreen({ open: !full }),
          }),
        ),
        h.view.style({ flexDirection: "row", gap: 4 }).children(
          ...steps.map((_s, i) =>
            Pressable(h, {
              onPress: ExplainerMessage.SelectedStep({ index: i }),
              props: { pressedStyle: { opacity: 0.7 } },
            })
              .key(String(i))
              .style({ flex: 1, paddingVertical: 6 })
              .children(
                h.view.style({
                  height: 4,
                  borderRadius: 2,
                  backgroundColor: model.activeStep >= i ? colors.accent : colors.border,
                }),
              ),
          ),
        ),
        h.view
          .style({
            height: full ? 380 : 240,
            ...(full ? { flex: 1 } : {}),
            borderRadius: 12,
            overflow: "hidden",
            backgroundColor: "#101215",
            borderWidth: 1,
            borderColor: colors.border,
          })
          .children(
            WebEmbed(h, {
              key: `svg-${exp.id}-${model.activeStep}-${full ? "full" : "inline"}`,
              uri: svgDataHtmlUri(current.svg, "#101215", full),
              scrollEnabled: full,
            }).style({ flex: 1, width: "100%", height: "100%" }),
          ),
        h.view.style({ gap: 4 }).children(
          h.text.style({ color: colors.ink, fontSize: 15, fontWeight: "700" }).children(current.title),
          h.text.style({ color: colors.muted, fontSize: 13, lineHeight: 19 }).children(current.detail),
        ),
        h.view.style({ ...rowStyle, justifyContent: "space-between", paddingTop: 4 }).children(
          ActionButton(h, {
            label: "← Previous",
            variant: "secondary",
            compact: true,
            disabled: model.activeStep <= 0,
            onPress: ExplainerMessage.SelectedStep({ index: Math.max(0, model.activeStep - 1) }),
          }),
          ActionButton(h, {
            label: "Next →",
            variant: "secondary",
            compact: true,
            disabled: model.activeStep >= steps.length - 1,
            onPress: ExplainerMessage.SelectedStep({ index: Math.min(steps.length - 1, model.activeStep + 1) }),
          }),
        ),
      )
    }

    return h.view
      .style({
        marginTop: 8,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface,
        overflow: "hidden",
      })
      .children(
        h.view.style({ padding: 12, gap: 8 }).children(
          h.view.style({ ...rowStyle, flexWrap: "wrap", gap: 6 }).children(
            PillBadge(h, badge.label.toUpperCase(), { bg: badge.bg, fg: badge.fg }),
            stats?.filesChanged !== undefined
              ? h.text
                  .style({ color: colors.muted, fontFamily: "Menlo", fontSize: 12 })
                  .children(`${stats.filesChanged} files`)
              : null,
            stats?.additions !== undefined
              ? h.text
                  .style({ color: colors.emerald, fontFamily: "Menlo", fontSize: 12 })
                  .children(`+${stats.additions}`)
              : null,
            stats?.deletions !== undefined
              ? h.text
                  .style({ color: colors.red, fontFamily: "Menlo", fontSize: 12 })
                  .children(`-${stats.deletions}`)
              : null,
            stats?.testsPassed
              ? PillBadge(h, stats.testsPassed, { bg: colors.emeraldBg, fg: colors.emeraldSoft })
              : null,
          ),
          h.text.style({ color: colors.ink, fontSize: 15, fontWeight: "700" }).children(exp.title),
          exp.summary
            ? h.text.style({ color: colors.muted, fontSize: 14, lineHeight: 20 }).children(exp.summary)
            : null,
          !model.expanded && overview?.svg
            ? Pressable(h, {
                onPress: ExplainerMessage.ToggledExpanded(),
                props: { pressedStyle: { opacity: 0.85 } },
              })
                .style({
                  height: 200,
                  borderRadius: 10,
                  overflow: "hidden",
                  backgroundColor: "#101215",
                  borderWidth: 1,
                  borderColor: colors.border,
                })
                .children(
                  WebEmbed(h, {
                    key: `overview-${exp.id}`,
                    uri: svgDataHtmlUri(overview.svg, "#101215", false),
                    scrollEnabled: false,
                  }).style({ flex: 1, width: "100%", height: "100%" }),
                )
            : null,
          hasDetails
            ? h.view.style({ alignItems: "flex-start" }).children(
                ActionButton(h, {
                  label: model.expanded
                    ? current?.svg
                      ? "Hide walkthrough"
                      : "Hide explainer"
                    : current?.svg
                      ? `View walkthrough · ${steps.length} steps`
                      : `Inspect explainer${steps.length ? ` · ${steps.length} steps` : ""}${exp.sections.length ? ` · ${exp.sections.length} sections` : ""}`,
                  variant: "secondary",
                  compact: true,
                  onPress: ExplainerMessage.ToggledExpanded(),
                }),
              )
            : null,
        ),
        model.expanded && hasDetails
          ? h.view
              .style({
                borderTopWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.bg,
                padding: 12,
                gap: 12,
              })
              .children(
                exp.diagram
                  ? h.scroll
                      .prop("horizontal", true)
                      .style({
                        borderRadius: 10,
                        borderWidth: 1,
                        borderColor: colors.border,
                        backgroundColor: colors.surface,
                        padding: 10,
                      })
                      .children(
                        h.text
                          .style({ color: colors.ink, fontFamily: "Menlo", fontSize: 12, lineHeight: 18 })
                          .children(exp.diagram),
                      )
                  : null,
                current?.svg ? renderSvgPlayer(false) : null,
                current?.svg && model.full
                  ? Modal(h, {
                      onRequestClose: ExplainerMessage.FullScreen({ open: false }),
                      animationType: "slide",
                    }).children(
                      SafeArea(h)
                        .style({ flex: 1, backgroundColor: colors.surface, padding: 16, gap: 12 })
                        .children(
                          h.text.style({ color: colors.ink, fontSize: 17, fontWeight: "700" }).children(exp.title),
                          renderSvgPlayer(true),
                        ),
                    )
                  : null,
                !current?.svg && steps.length > 0
                  ? h.view.style({ gap: 8 }).children(
                      h.view.style({ flexDirection: "row", flexWrap: "wrap", gap: 6 }).children(
                        ...steps.map((step, i) => {
                          const active = model.activeStep === i
                          return Pressable(h, {
                            onPress: ExplainerMessage.SelectedStep({ index: i }),
                            props: { pressedStyle: { opacity: 0.7 } },
                          })
                            .key(String(i))
                            .style({
                              ...rowStyle,
                              gap: 6,
                              borderRadius: 999,
                              borderWidth: 1,
                              borderColor: active ? colors.accent : colors.border,
                              backgroundColor: active ? colors.accentBg : "transparent",
                              paddingHorizontal: 10,
                              paddingVertical: 5,
                            })
                            .children(
                              h.view.style({
                                width: 8,
                                height: 8,
                                borderRadius: 4,
                                backgroundColor: stepDotColor[step.status ?? "note"],
                              }),
                              h.text
                                .style({
                                  color: active ? colors.ink : colors.muted,
                                  fontSize: 12,
                                  fontWeight: "600",
                                })
                                .children(`${i + 1}. ${step.title}`),
                            )
                        }),
                      ),
                      steps[model.activeStep]
                        ? h.view
                            .style({
                              borderRadius: 12,
                              borderWidth: 1,
                              borderColor: colors.border,
                              backgroundColor: colors.surface,
                              padding: 12,
                              gap: 4,
                            })
                            .children(
                              h.text
                                .style({ color: colors.ink, fontSize: 14, fontWeight: "700" })
                                .children(steps[model.activeStep]!.title),
                              h.text
                                .style({ color: colors.muted, fontSize: 13, lineHeight: 19 })
                                .children(steps[model.activeStep]!.detail),
                            )
                        : null,
                    )
                  : null,
                ...exp.sections.map((section, idx) =>
                  h.view
                    .key(String(idx))
                    .style({
                      borderRadius: 12,
                      borderWidth: 1,
                      borderColor: colors.border,
                      backgroundColor: colors.surface,
                      padding: 12,
                      gap: 6,
                    })
                    .children(
                      h.text.style({ color: colors.ink, fontSize: 14, fontWeight: "700" }).children(section.heading),
                      section.body
                        ? h.text.style({ color: colors.muted, fontSize: 13, lineHeight: 19 }).children(section.body)
                        : null,
                      section.files && section.files.length > 0
                        ? h.view.style({ flexDirection: "row", flexWrap: "wrap", gap: 6 }).children(
                            ...section.files.map((f) =>
                              h.view
                                .key(f)
                                .style({
                                  borderRadius: 6,
                                  backgroundColor: colors.surfaceAlt,
                                  paddingHorizontal: 6,
                                  paddingVertical: 3,
                                })
                                .children(
                                  h.text
                                    .style({ color: colors.ink, fontFamily: "Menlo", fontSize: 11 })
                                    .children(f),
                                ),
                            ),
                          )
                        : null,
                      section.code
                        ? h.scroll
                            .prop("horizontal", true)
                            .style({
                              borderRadius: 8,
                              borderWidth: 1,
                              borderColor: colors.border,
                              backgroundColor: colors.bg,
                              padding: 10,
                            })
                            .children(
                              h.text
                                .style({ color: colors.ink, fontFamily: "Menlo", fontSize: 12, lineHeight: 18 })
                                .children(section.code),
                            )
                        : null,
                    ),
                ),
              )
          : null,
      )
  },
})
