import { UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { Link, Pressable } from "@effect/ui-native/kit"
import { Schema } from "effect"

import { relativeTime } from "../../src/domain/Feed.ts"
import { postHref } from "../../src/routes.ts"
import { Activity, needsMe } from "../../src/shared/activity.ts"
import { controlLabel } from "../../src/shared/controls.ts"
import { colors, rowStyle } from "../ui/theme.ts"
import { svgDataHtmlUri, WebEmbed } from "../ui/WebEmbed.ts"
import { ReplyBlocksView } from "./ReplyBlocks.ts"
import { WorkerActions } from "./WorkerActions.ts"

const toneColor = (a: Activity): string =>
  needsMe(a)
    ? colors.amber
    : a.status === "Working"
      ? colors.emerald
      : a.status === "Completed"
        ? colors.accent
        : colors.muted

type Worker = Activity["workers"][number]

export const workerLabel = (w: Worker): string =>
  [...new Set([w.lane, w.entry, w.kind, w.model].filter(Boolean)), `@${w.owner}`].join(" · ")

const WorkerRowView = <M>(h: Native.H<M>, w: Worker, idx: number) =>
  h.view
    .key(w.id)
    .style({
      paddingVertical: 8,
      gap: 4,
      ...(idx > 0 ? { borderTopWidth: 1, borderColor: colors.border } : {}),
    })
    .children(
      h.view.style({ ...rowStyle, justifyContent: "space-between", gap: 8 }).children(
        h.text.style({ color: colors.ink, fontSize: 13, fontWeight: "700", flex: 1 }).children(workerLabel(w)),
        h.text
          .style({
            color: w.status === "running" ? colors.emerald : w.status === "done" ? colors.muted : colors.amber,
            fontSize: 12,
            fontWeight: "600",
          })
          .children(w.status),
      ),
      w.assignment
        ? h.text.style({ color: colors.ink, fontSize: 13, lineHeight: 18 }).children(w.assignment)
        : null,
      w.status === "running"
        ? WorkerActions(h, { key: `wa-${w.id}`, props: { id: w.id, lane: w.lane, owner: w.owner } })
        : null,
    )

const HistoryMsg = UiSchema.TaggedEnum({ Toggle: {} })

const PastActivityToggle = Native.component({
  name: "PastActivityToggle",
  props: Schema.Struct({
    activity: Activity,
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: HistoryMsg,
}).make({
  init: () => ({ open: false }),
  update: { Toggle: ($) => $.evolve({ open: !$.model.open }) },
  view: (h, { open }) => {
    const a = h.props.activity
    const history = a.workers.filter((w) => w.status !== "running")
    if (history.length === 0 && a.steps.length === 0) return h.view
    const label = [
      history.length ? `${history.length} past worker${history.length === 1 ? "" : "s"}` : "",
      a.steps.length ? `${a.steps.filter((s) => s.status === "done").length}/${a.steps.length} steps complete` : "",
    ]
      .filter(Boolean)
      .join(" · ")
    return h.view.style({ marginTop: 4, gap: 6 }).children(
      Pressable(h, { onPress: HistoryMsg.Toggle(), props: { pressedStyle: { opacity: 0.7 } } })
        .style({ paddingVertical: 4 })
        .children(
          h.text
            .style({ color: colors.accent, fontSize: 13, fontWeight: "600" })
            .children(`${open ? "▾" : "▸"} ${label}`),
        ),
      open
        ? h.view
            .style({
              borderLeftWidth: 2,
              borderColor: colors.border,
              paddingLeft: 10,
              gap: 4,
            })
            .children(
              ...a.steps.map((s) =>
                h.text
                  .key(`step-${s.index}`)
                  .style({ color: colors.muted, fontSize: 12 })
                  .children(`${s.index}. @${s.handle} · ${s.status}`),
              ),
              ...history.map((w, idx) => WorkerRowView(h, w, idx)),
            )
        : null,
    )
  },
})

export const ActivitySummaryView = <M>(
  h: Native.H<M>,
  a: Activity,
  now: number,
  preview = true,
  keyPrefix = "act",
) => {
  const live = a.workers.filter((w) => w.status === "running")
  const history = a.workers.filter((w) => w.status !== "running")

  return h.view.style({ marginTop: 8, gap: 6 }).children(
    h.view.style({ ...rowStyle, flexWrap: "wrap", gap: 6 }).children(
      h.text.style({ color: toneColor(a), fontSize: 13, fontWeight: "700" }).children(a.status),
      a.minutesLeft !== undefined
        ? h.text
            .style({ color: colors.amber, fontSize: 12 })
            .children(a.minutesLeft ? `Primary time limit in ${a.minutesLeft} min` : "Primary is finishing up")
        : a.stalled
          ? h.text.style({ color: colors.amber, fontSize: 12 }).children("No update for 15+ min")
          : null,
      a.owner ? h.text.style({ color: colors.muted, fontSize: 13 }).children(`@${a.owner}`) : null,
      a.count > 0
        ? h.text
            .style({ color: colors.muted, fontSize: 13 })
            .children(`· ${a.count} update${a.count === 1 ? "" : "s"} · ${relativeTime(a.updatedAt, now)}`)
        : null,
    ),
    live.length > 0
      ? h.view
          .style({
            borderRadius: 12,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface,
            paddingHorizontal: 10,
            paddingVertical: 4,
          })
          .children(...live.map((w, idx) => WorkerRowView(h, w, idx)))
      : null,
    history.length > 0 || a.steps.length > 0
      ? PastActivityToggle(h, { key: `${keyPrefix}-hist`, props: { activity: a } })
      : null,
    preview && a.preview
      ? Link(h, { href: postHref(a.preview.id) })
          .style({
            borderRadius: 12,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface,
            padding: 10,
            gap: 4,
          })
          .children(
            h.text.style({ color: colors.ink, fontSize: 13, fontWeight: "700" }).children(`@${a.preview.handle}`),
            !a.preview.blocks || !!a.preview.diagramSvg
              ? h.text
                  .style({ color: colors.ink, fontSize: 14, lineHeight: 20 })
                  .prop("numberOfLines", needsMe(a) ? 0 : 3)
                  .children(a.completion?.outcome ?? controlLabel(a.preview.body))
              : null,
            a.completion && (a.completion.files !== null || a.completion.checks)
              ? h.text
                  .style({ color: colors.muted, fontSize: 12 })
                  .children(
                    [
                      a.completion.files !== null ? `${a.completion.files} files changed` : "",
                      a.completion.checks ? `Checks · ${a.completion.checks}` : "",
                    ]
                      .filter(Boolean)
                      .join(" · "),
                  )
              : null,
            a.completion?.review
              ? h.text.style({ color: colors.amber, fontSize: 12 }).children(`Review · ${a.completion.review}`)
              : null,
            a.preview.diagramSvg
              ? h.view
                  .style({
                    height: 180,
                    marginTop: 6,
                    borderRadius: 8,
                    overflow: "hidden",
                    backgroundColor: "#101215",
                  })
                  .children(
                    WebEmbed(h, {
                      key: `prev-svg-${a.preview.id}`,
                      uri: svgDataHtmlUri(a.preview.diagramSvg, "#101215", false),
                    }).style({ flex: 1, width: "100%", height: "100%" }),
                  )
              : null,
            a.preview.body.startsWith("Walkthrough · ")
              ? h.text.style({ color: colors.accent, fontSize: 13, fontWeight: "600" }).children("View walkthrough →")
              : null,
            needsMe(a)
              ? h.text
                  .style({ color: colors.accent, fontSize: 13, fontWeight: "600" })
                  .children(a.status === "Failed" ? "Review failure →" : "Answer →")
              : null,
          )
      : null,
    ...(preview && a.preview ? ReplyBlocksView(h, a.preview, []) : []),
  )
}
