import { Subscription, UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { Image, Link, Modal, Pressable, SafeArea } from "@effect/ui-native/kit"
import { Effect, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"

import { isAgent } from "../../src/domain/Feed.ts"
import { GetReels } from "../../src/queries/GetReels.ts"
import { MarkReelSeen } from "../../src/queries/MarkReelSeen.ts"
import { postHref, profileHref } from "../../src/routes.ts"
import {
  findGroup,
  groupStories,
  isUnseen,
  storyId,
  withSeen,
  type StoryGroup,
  type StoryItem,
} from "../../src/shared/stories.ts"
import { defaultBaseUrl, resolveServerUrl } from "../services/config.ts"
import { ActionButton, AgentBadgeView, AvatarView, colors, rowStyle } from "../ui/theme.ts"
import { videoDataHtmlUri, WebEmbed } from "../ui/WebEmbed.ts"
import { ReferenceChipView } from "./MediaGallery.ts"

export const StoriesMessage = UiSchema.TaggedEnum({
  Opened: { handle: Schema.String },
  Closed: {},
  Next: {},
  Prev: {},
  ToggledMute: {},
})

type Reels = ReadonlyArray<StoryItem>

const reelsOf = ($: { queries: { reels: AsyncResult.AsyncResult<{ reels: Reels }, unknown> } }): Reels =>
  AsyncResult.isSuccess($.queries.reels) ? $.queries.reels.value.reels : []

const rowGroups = (reels: Reels, viewed: ReadonlyArray<string>): StoryGroup[] =>
  groupStories(reels, (item) => isUnseen(item) && !viewed.includes(storyId(item)))

const viewerGroups = (reels: Reels, queue: ReadonlyArray<string>): StoryGroup[] =>
  groupStories(reels, (item) => queue.includes(storyId(item)))

type Model = {
  readonly openHandle: string | null
  readonly index: number
  readonly muted: boolean
  readonly viewed: ReadonlyArray<string>
  readonly queue: ReadonlyArray<string>
}

const currentItem = (
  model: Pick<Model, "openHandle" | "index">,
  groups: ReadonlyArray<StoryGroup>,
): StoryItem | undefined =>
  model.openHandle ? findGroup(groups, model.openHandle)?.group.items[model.index] : undefined

const advance = (model: Model, groups: ReadonlyArray<StoryGroup>, direction: 1 | -1): Model => {
  if (!model.openHandle) return model
  const found = findGroup(groups, model.openHandle)
  if (!found) return { ...model, openHandle: null, index: 0 }
  const nextIndex = model.index + direction
  if (nextIndex >= 0 && nextIndex < found.group.items.length) return { ...model, index: nextIndex }
  const nextGroup = groups[found.index + direction]
  if (direction === 1 && nextGroup) return { ...model, openHandle: nextGroup.author.handle, index: 0 }
  if (direction === -1 && nextGroup) {
    return { ...model, openHandle: nextGroup.author.handle, index: Math.max(0, nextGroup.items.length - 1) }
  }
  if (direction === 1) return { ...model, openHandle: null, index: 0 }
  return model
}

const stepFrom = (model: Model, reels: Reels, direction: 1 | -1) => {
  const groups = viewerGroups(reels, model.queue)
  const next = advance(model, groups, direction)
  const moved = next.openHandle !== model.openHandle || next.index !== model.index
  const item = next.openHandle !== null && moved ? currentItem(next, groups) : undefined
  return { next, mediaId: item ? storyId(item) : null }
}

export const StoriesTray = Native.component({
  name: "StoriesTray",
  props: Schema.Struct({ baseUrl: Schema.optionalKey(Schema.String) }),
  model: Schema.Struct({
    openHandle: Schema.NullOr(Schema.String),
    index: Schema.Number,
    muted: Schema.Boolean,
    viewed: Schema.Array(Schema.String),
    queue: Schema.Array(Schema.String),
  }),
  message: StoriesMessage,
  queries: { reels: { query: GetReels, args: () => ({}) } },
}).make({
  init: () => ({ openHandle: null, index: 0, muted: true, viewed: [], queue: [] }),
  update: {
    Opened: ($, { handle }) => {
      const reels = reelsOf($)
      const groups = rowGroups(reels, $.model.viewed)
      const found = findGroup(groups, handle)
      if (!found) return $.model
      const queue = groups.flatMap((g) => g.items.map(storyId))
      const item = found.group.items[0]!
      return $.evolve({
        openHandle: handle,
        index: 0,
        queue,
        viewed: withSeen($.model.viewed, storyId(item)),
      }).run(MarkReelSeen.make({ mediaId: storyId(item) }))
    },
    Closed: ($) => $.evolve({ openHandle: null, index: 0 }),
    Next: ($) => {
      const { next, mediaId } = stepFrom($.model, reelsOf($), 1)
      const fields = { openHandle: next.openHandle, index: next.index }
      return mediaId === null
        ? $.evolve(fields)
        : $.evolve({ ...fields, viewed: withSeen($.model.viewed, mediaId) }).run(MarkReelSeen.make({ mediaId }))
    },
    Prev: ($) => {
      const { next, mediaId } = stepFrom($.model, reelsOf($), -1)
      const fields = { openHandle: next.openHandle, index: next.index }
      return mediaId === null
        ? $.evolve(fields)
        : $.evolve({ ...fields, viewed: withSeen($.model.viewed, mediaId) }).run(MarkReelSeen.make({ mediaId }))
    },
    ToggledMute: ($) => $.evolve({ muted: !$.model.muted }),
  },
  subscriptions: ($) => {
    const { model } = $
    const groups = viewerGroups(reelsOf($), model.queue)
    const item = currentItem(model, groups)
    const durationMs = item?.media.durationMs && item.media.durationMs > 0 ? item.media.durationMs : 15_000
    return [
      model.openHandle !== null &&
        item &&
        Subscription.make("story-advance", `${model.openHandle}:${model.index}:${durationMs}`, () =>
          Stream.fromEffect(Effect.sleep(`${durationMs} millis`).pipe(Effect.as(StoriesMessage.Next()))),
        ),
    ]
  },
  view: (h, model) => {
    const baseUrl = h.props.baseUrl ?? defaultBaseUrl()
    const reels = AsyncResult.isSuccess(h.queries.reels) ? h.queries.reels.value.reels : []
    const visibleGroups = rowGroups(reels, model.viewed)
    const activeGroups = viewerGroups(reels, model.queue)
    const found = model.openHandle ? findGroup(activeGroups, model.openHandle) : undefined
    const activeItem = found?.group.items[model.index]

    if (visibleGroups.length === 0 && !activeItem) return h.view

    return h.view.children(
      visibleGroups.length > 0
        ? h.view
            .style({ borderBottomWidth: 1, borderColor: colors.border, paddingVertical: 10 })
            .children(
              h.scroll
                .prop("horizontal", true)
                .prop("showsHorizontalScrollIndicator", false)
                .children(
                  h.view.style({ flexDirection: "row", gap: 14, paddingHorizontal: 14 }).children(
                    ...visibleGroups.map((group) =>
                      Pressable(h, {
                        onPress: StoriesMessage.Opened({ handle: group.author.handle }),
                        props: { pressedStyle: { opacity: 0.7 } },
                      })
                        .key(group.author.handle)
                        .style({ alignItems: "center", width: 68, gap: 4 })
                        .children(
                          h.view
                            .style({
                              padding: 2,
                              borderRadius: 32,
                              borderWidth: 2,
                              borderColor: colors.accent,
                            })
                            .children(AvatarView(h, group.author, "lg")),
                          group.items.length > 1
                            ? h.view
                                .style({
                                  position: "absolute",
                                  top: 0,
                                  right: 4,
                                  borderRadius: 999,
                                  backgroundColor: colors.accent,
                                  paddingHorizontal: 5,
                                  paddingVertical: 1,
                                })
                                .children(
                                  h.text
                                    .style({ color: colors.white, fontSize: 10, fontWeight: "800" })
                                    .children(String(group.items.length)),
                                )
                            : null,
                          h.text
                            .style({ color: colors.ink, fontSize: 11, fontWeight: "600" })
                            .prop("numberOfLines", 1)
                            .children(`@${group.author.handle}`),
                        ),
                    ),
                  ),
                ),
            )
        : null,
      activeItem && found
        ? Modal(h, { onRequestClose: StoriesMessage.Closed(), animationType: "fade" }).children(
            SafeArea(h).style({ flex: 1, backgroundColor: colors.bg }).children(
              h.view.style({ paddingHorizontal: 12, paddingTop: 8, gap: 10 }).children(
                h.view.style({ flexDirection: "row", gap: 4 }).children(
                  ...found.group.items.map((_s, i) =>
                    h.view
                      .key(String(i))
                      .style({
                        flex: 1,
                        height: 3,
                        borderRadius: 2,
                        backgroundColor: i <= model.index ? colors.white : "rgba(255,255,255,0.28)",
                      }),
                  ),
                ),
                h.view.style({ ...rowStyle, justifyContent: "space-between", gap: 8 }).children(
                  Link(h, { href: profileHref(found.group.author.handle), onPress: StoriesMessage.Closed() })
                    .style({ ...rowStyle, gap: 8, flex: 1 })
                    .children(
                      AvatarView(h, found.group.author, "sm"),
                      h.text
                        .style({ color: colors.white, fontSize: 14, fontWeight: "700" })
                        .children(found.group.author.name),
                      isAgent(found.group.author) ? AgentBadgeView(h) : null,
                      h.text
                        .style({ color: colors.muted, fontSize: 13 })
                        .children(`@${found.group.author.handle}`),
                    ),
                  h.view.style({ ...rowStyle, gap: 8 }).children(
                    ActionButton(h, {
                      label: model.muted ? "Muted" : "Sound",
                      variant: "secondary",
                      compact: true,
                      onPress: StoriesMessage.ToggledMute(),
                    }),
                    ActionButton(h, {
                      label: "×",
                      variant: "secondary",
                      compact: true,
                      onPress: StoriesMessage.Closed(),
                    }),
                  ),
                ),
              ),
              h.view.style({ flex: 1, marginVertical: 10 }).children(
                activeItem.media.kind === "image"
                  ? Image(h, { source: resolveServerUrl(baseUrl, activeItem.media.url) }).style({
                      flex: 1,
                      width: "100%",
                      height: "100%",
                      resizeMode: "contain",
                    })
                  : WebEmbed(h, {
                      key: `story-${activeItem.media.id}-${model.muted ? "m" : "u"}`,
                      uri: videoDataHtmlUri(resolveServerUrl(baseUrl, activeItem.media.url), {
                        muted: model.muted,
                        autoplay: true,
                        loop: true,
                        controls: false,
                        cover: false,
                      }),
                    }).style({ flex: 1, width: "100%", height: "100%" }),
              ),
              h.view.style({ paddingHorizontal: 14, paddingBottom: 14, gap: 10 }).children(
                activeItem.media.caption
                  ? h.text.style({ color: colors.white, fontSize: 15, lineHeight: 21 }).children(activeItem.media.caption)
                  : null,
                h.view.style({ ...rowStyle, justifyContent: "space-between", gap: 8, flexWrap: "wrap" }).children(
                  ReferenceChipView(h, activeItem.media, activeItem.post.id),
                  Link(h, { href: postHref(activeItem.post.id), onPress: StoriesMessage.Closed() })
                    .style({
                      borderRadius: 999,
                      backgroundColor: colors.accent,
                      paddingHorizontal: 14,
                      paddingVertical: 7,
                    })
                    .children(h.text.style({ color: colors.white, fontSize: 13, fontWeight: "700" }).children("Reply")),
                ),
                h.view.style({ ...rowStyle, justifyContent: "space-between", gap: 12 }).children(
                  ActionButton(h, {
                    label: "← Prev",
                    variant: "secondary",
                    compact: true,
                    onPress: StoriesMessage.Prev(),
                  }),
                  h.text
                    .style({ color: colors.muted, fontSize: 12 })
                    .children(`${model.index + 1} / ${found.group.items.length}`),
                  ActionButton(h, {
                    label: "Next →",
                    variant: "secondary",
                    compact: true,
                    onPress: StoriesMessage.Next(),
                  }),
                ),
              ),
            ),
          )
        : null,
    )
  },
})
