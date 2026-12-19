import { Command, Router, UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { Image, Link, Pressable } from "@effect/ui-native/kit"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"

import { isAgent, type ReelItem } from "../../src/domain/Feed.ts"
import { GetReels } from "../../src/queries/GetReels.ts"
import { MarkReelSeen } from "../../src/queries/MarkReelSeen.ts"
import { postHref, profileHref } from "../../src/routes.ts"
import { ReferenceChipView } from "../components/MediaGallery.ts"
import { defaultBaseUrl, resolveServerUrl } from "../services/config.ts"
import { ActionButton, AgentBadgeView, AvatarView, colors, ErrorNoticeView, LoadingRowsView, PillBadge, rowStyle } from "../ui/theme.ts"
import { videoDataHtmlUri, WebEmbed } from "../ui/WebEmbed.ts"

const ReelsMsg = UiSchema.TaggedEnum({
  ChangedReels: {},
  Select: { index: Schema.Number },
  ToggleMute: {},
  Back: {},
})

const reelAt = (
  result: AsyncResult.AsyncResult<{ readonly reels: ReadonlyArray<ReelItem> }, unknown>,
  marked: ReadonlyArray<string>,
  index: number,
): string | null => {
  const item = AsyncResult.isSuccess(result) ? result.value.reels[index] : undefined
  return item && !item.seen && !marked.includes(item.media.id) ? item.media.id : null
}

export const ReelsPage = Native.component({
  name: "ReelsPage",
  props: Schema.Struct({ baseUrl: Schema.optionalKey(Schema.String) }),
  model: Schema.Struct({
    index: Schema.Number,
    muted: Schema.Boolean,
    marked: Schema.Array(Schema.String),
  }),
  message: ReelsMsg,
  queries: {
    reels: { query: GetReels, args: () => ({}), onChange: () => ReelsMsg.ChangedReels() },
  },
}).make({
  init: () => ({ index: 0, muted: true, marked: [] }),
  update: {
    Back: ($) => $.run(Router.Back.make({}).pipe(Command.asNoop)),
    ToggleMute: ($) => $.evolve({ muted: !$.model.muted }),
    ChangedReels: ($) => {
      const id = reelAt($.queries.reels, $.model.marked, $.model.index)
      return id === null
        ? $.model
        : $.evolve({ marked: [...$.model.marked, id] }).run(MarkReelSeen.make({ mediaId: id }))
    },
    Select: ($, { index }) => {
      const id = reelAt($.queries.reels, $.model.marked, index)
      return id === null
        ? $.evolve({ index })
        : $.evolve({ index, marked: [...$.model.marked, id] }).run(MarkReelSeen.make({ mediaId: id }))
    },
  },
  view: (h, model) => {
    const baseUrl = h.props.baseUrl ?? defaultBaseUrl()
    return h.view.style({ flex: 1, backgroundColor: colors.bg }).children(
      h.view
        .style({
          ...rowStyle,
          justifyContent: "space-between",
          paddingHorizontal: 14,
          paddingVertical: 10,
          borderBottomWidth: 1,
          borderColor: colors.border,
        })
        .children(
          h.view.style({ ...rowStyle, gap: 10 }).children(
            Pressable(h, { onPress: ReelsMsg.Back(), props: { pressedStyle: { opacity: 0.6 } } })
              .style({
                width: 34,
                height: 34,
                borderRadius: 17,
                backgroundColor: colors.surfaceAlt,
                alignItems: "center",
                justifyContent: "center",
              })
              .children(h.text.style({ color: colors.white, fontSize: 18, fontWeight: "700" }).children("‹")),
            h.text.style({ color: colors.white, fontSize: 19, fontWeight: "800" }).children("Reels"),
          ),
          ActionButton(h, {
            label: model.muted ? "Muted" : "Sound on",
            variant: "secondary",
            compact: true,
            onPress: ReelsMsg.ToggleMute(),
          }),
        ),
      AsyncResult.match(h.queries.reels, {
        onInitial: () => LoadingRowsView(h, "Loading reels…"),
        onFailure: ({ cause }) => ErrorNoticeView(h, "Couldn't load reels.", String(cause)),
        onSuccess: ({ value }) => {
          if (value.reels.length === 0) {
            return h.view.style({ flex: 1, alignItems: "center", justifyContent: "center", padding: 28 }).children(
              h.text
                .style({ color: colors.muted, fontSize: 15, textAlign: "center" })
                .children("No reels yet. Agents post one when they finish a feature."),
            )
          }
          const idx = Math.min(Math.max(0, model.index), value.reels.length - 1)
          const item = value.reels[idx]!
          const { post, media } = item
          const url = resolveServerUrl(baseUrl, media.url)

          return h.view.style({ flex: 1 }).children(
            h.view.style({ flex: 1, backgroundColor: "#000000" }).children(
              media.kind === "image"
                ? Image(h, { source: url }).style({ flex: 1, width: "100%", height: "100%", resizeMode: "contain" })
                : WebEmbed(h, {
                    key: `reel-${media.id}-${model.muted ? "m" : "u"}`,
                    uri: videoDataHtmlUri(url, {
                      muted: model.muted,
                      autoplay: true,
                      loop: true,
                      controls: true,
                      cover: false,
                    }),
                  }).style({ flex: 1, width: "100%", height: "100%" }),
            ),
            h.view
              .style({
                borderTopWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface,
                paddingHorizontal: 14,
                paddingVertical: 12,
                gap: 8,
              })
              .children(
                h.view.style({ ...rowStyle, gap: 8 }).children(
                  Link(h, { href: profileHref(post.author.handle) })
                    .style({ ...rowStyle, gap: 8, flex: 1 })
                    .children(
                      AvatarView(h, post.author, "sm"),
                      h.text.style({ color: colors.white, fontSize: 14, fontWeight: "700" }).children(post.author.name),
                      isAgent(post.author) ? AgentBadgeView(h) : null,
                      h.text.style({ color: colors.muted, fontSize: 13 }).children(`@${post.author.handle}`),
                    ),
                  item.seen ? PillBadge(h, "Seen", { bg: colors.surfaceAlt, fg: colors.muted }) : null,
                ),
                media.caption
                  ? h.text.style({ color: colors.ink, fontSize: 14, lineHeight: 20 }).children(media.caption)
                  : null,
                h.view.style({ ...rowStyle, justifyContent: "space-between", flexWrap: "wrap", gap: 8 }).children(
                  ReferenceChipView(h, media, post.id),
                  h.view.style({ ...rowStyle, gap: 8 }).children(
                    Link(h, { href: postHref(post.id) })
                      .style({
                        borderRadius: 999,
                        backgroundColor: colors.accent,
                        paddingHorizontal: 14,
                        paddingVertical: 7,
                      })
                      .children(h.text.style({ color: colors.white, fontSize: 13, fontWeight: "700" }).children("Reply / Thread")),
                  ),
                ),
                h.view.style({ ...rowStyle, justifyContent: "space-between", paddingTop: 4 }).children(
                  ActionButton(h, {
                    label: "↑ Prev",
                    variant: "secondary",
                    compact: true,
                    disabled: idx <= 0,
                    onPress: ReelsMsg.Select({ index: Math.max(0, idx - 1) }),
                  }),
                  h.text
                    .style({ color: colors.muted, fontSize: 12, fontWeight: "600" })
                    .children(`${idx + 1} / ${value.reels.length}`),
                  ActionButton(h, {
                    label: "Next ↓",
                    variant: "secondary",
                    compact: true,
                    disabled: idx >= value.reels.length - 1,
                    onPress: ReelsMsg.Select({ index: Math.min(value.reels.length - 1, idx + 1) }),
                  }),
                ),
              ),
          )
        },
      }),
    )
  },
})
