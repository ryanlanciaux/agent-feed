import { Command, UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { Image, Link, Modal, Pressable, SafeArea, Share } from "@effect/ui-native/kit"
import { Schema } from "effect"

import { postHref } from "../../src/routes.ts"
import { Media } from "../../src/shared/media.ts"
import { defaultBaseUrl, resolveServerUrl } from "../services/config.ts"
import { ActionButton, colors, rowStyle } from "../ui/theme.ts"
import { videoDataHtmlUri, videoPosterHtmlUri, WebEmbed } from "../ui/WebEmbed.ts"

export const referenceHref = (media: Media, postId: string): string => media.cardUrl ?? postHref(postId)

export const referenceLabel = (media: Media): string => {
  if (media.cardId) return `Card ${media.cardId} on the board`
  if (media.cardUrl && /4317/.test(media.cardUrl)) return media.cardUrl.replace(/^https?:\/\//, "")
  return "Open thread"
}

export const ReferenceChipView = <M>(h: Native.H<M>, media: Media, postId: string) =>
  Link(h, { href: referenceHref(media, postId) })
    .style({
      ...rowStyle,
      alignSelf: "flex-start",
      gap: 6,
      borderRadius: 999,
      backgroundColor: "rgba(255, 255, 255, 0.92)",
      paddingHorizontal: 12,
      paddingVertical: 6,
    })
    .children(
      h.text.style({ color: "#000000", fontSize: 13, fontWeight: "700" }).children("↗"),
      h.text
        .style({ color: "#000000", fontSize: 13, fontWeight: "600" })
        .prop("numberOfLines", 1)
        .children(referenceLabel(media)),
    )

const formatDuration = (ms: number | null): string => {
  if (!ms || ms <= 0) return ""
  const totalSec = Math.max(1, Math.round(ms / 1000))
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  return `${m}:${s < 10 ? "0" : ""}${s}`
}

const tileHeight = (item: Media, multiple: boolean): number => {
  if (multiple) return 220
  if (item.kind === "reel") return 380
  if (item.width && item.height && item.width > 0 && item.height > 0) {
    const ratio = item.height / item.width
    return Math.round(Math.max(190, Math.min(380, 320 * ratio)))
  }
  return 230
}

const GalleryMessage = UiSchema.TaggedEnum({
  Open: { index: Schema.Number },
  Close: {},
  Zoom: {},
  ShareUrl: { url: Schema.String, title: Schema.String },
})

const GalleryComponent = Native.component({
  name: "MediaGallery",
  props: Schema.Struct({
    items: Schema.Array(Media),
    postId: Schema.String,
    baseUrl: Schema.String,
  }),
  model: Schema.Struct({
    index: Schema.NullOr(Schema.Number),
    zoom: Schema.Boolean,
  }),
  message: GalleryMessage,
}).make({
  init: () => ({ index: null, zoom: false }),
  update: {
    Open: ($, { index }) => $.evolve({ index, zoom: false }),
    Close: ($) => $.evolve({ index: null, zoom: false }),
    Zoom: ($) => $.evolve({ zoom: !$.model.zoom }),
    ShareUrl: ($, { url, title }) =>
      $.run(Share.Share.make({ message: title ? `${title}\n${url}` : url, url }).pipe(Command.asNoop)),
  },
  view: (h, { index, zoom }) => {
    const { items, postId, baseUrl } = h.props
    const multiple = items.length > 1
    const current = index === null ? undefined : items[index]
    const labelOf = (item: Media, i: number) => item.caption || `${item.kind === "image" ? "Photo" : "Video"} ${i + 1}`

    const renderTile = (item: Media, i: number) => {
      const url = resolveServerUrl(baseUrl, item.url)
      const hgt = tileHeight(item, multiple)
      const dur = formatDuration(item.durationMs)
      const isVideo = item.kind !== "image"

      return h.view
        .key(item.id)
        .style({
          width: multiple ? 270 : "100%",
          height: hgt,
          borderRadius: 16,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: "#101214",
          overflow: "hidden",
        })
        .children(
          isVideo
            ? WebEmbed(h, {
                key: `poster-${item.id}`,
                uri: videoPosterHtmlUri(url, item.kind === "reel"),
                scrollEnabled: false,
              }).style({ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 })
            : Image(h, { source: url }).style({
                width: "100%",
                height: "100%",
                resizeMode: multiple ? "cover" : "contain",
              }),
          // Full-bleed press overlay so tapping anywhere on a photo or video opens the focused modal viewer.
          Pressable(h, {
            onPress: GalleryMessage.Open({ index: i }),
            props: { pressedStyle: { backgroundColor: "rgba(0,0,0,0.22)" } },
          })
            .style({
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              alignItems: "center",
              justifyContent: "center",
            })
            .children(
              isVideo
                ? h.view
                    .style({
                      width: 58,
                      height: 58,
                      borderRadius: 29,
                      borderWidth: 1.5,
                      borderColor: "rgba(255,255,255,0.65)",
                      backgroundColor: "rgba(0,0,0,0.62)",
                      alignItems: "center",
                      justifyContent: "center",
                    })
                    .children(h.text.style({ color: colors.white, fontSize: 24, paddingLeft: 3 }).children("▶"))
                : null,
              multiple
                ? h.view
                    .style({
                      position: "absolute",
                      top: 10,
                      right: 10,
                      borderRadius: 999,
                      backgroundColor: "rgba(0,0,0,0.75)",
                      paddingHorizontal: 8,
                      paddingVertical: 3,
                    })
                    .children(
                      h.text
                        .style({ color: colors.white, fontSize: 11, fontWeight: "700" })
                        .children(`${i + 1} / ${items.length}`),
                    )
                : null,
              isVideo && dur
                ? h.view
                    .style({
                      position: "absolute",
                      bottom: 10,
                      right: 10,
                      borderRadius: 6,
                      backgroundColor: "rgba(0,0,0,0.78)",
                      paddingHorizontal: 7,
                      paddingVertical: 3,
                    })
                    .children(h.text.style({ color: colors.white, fontSize: 11, fontWeight: "700" }).children(dur))
                : null,
              item.caption && !multiple
                ? h.view
                    .style({
                      position: "absolute",
                      left: 0,
                      right: 0,
                      bottom: 0,
                      backgroundColor: "rgba(0,0,0,0.65)",
                      paddingHorizontal: 12,
                      paddingVertical: 7,
                    })
                    .children(
                      h.text
                        .style({ color: colors.white, fontSize: 12, fontWeight: "500" })
                        .prop("numberOfLines", 1)
                        .children(item.caption),
                    )
                : null,
            ),
        )
    }

    return h.view.style({ marginTop: 8, gap: 8 }).children(
      multiple
        ? h.scroll
            .prop("horizontal", true)
            .prop("showsHorizontalScrollIndicator", false)
            .children(h.view.style({ flexDirection: "row", gap: 10 }).children(...items.map(renderTile)))
        : renderTile(items[0]!, 0),
      items[0]?.kind === "reel" ? ReferenceChipView(h, items[0], postId) : null,
      current !== undefined && index !== null
        ? Modal(h, {
            onRequestClose: GalleryMessage.Close(),
            animationType: "fade",
          }).children(
            SafeArea(h).style({ flex: 1, backgroundColor: "#000000" }).children(
              h.view
                .style({
                  ...rowStyle,
                  justifyContent: "space-between",
                  paddingHorizontal: 14,
                  paddingVertical: 12,
                  borderBottomWidth: 1,
                  borderColor: colors.border,
                  gap: 8,
                })
                .children(
                  h.text
                    .style({ color: colors.white, fontSize: 15, fontWeight: "700", flex: 1 })
                    .prop("numberOfLines", 1)
                    .children(multiple ? `${index + 1} of ${items.length}` : labelOf(current, index)),
                  current.kind === "image"
                    ? ActionButton(h, {
                        label: zoom ? "Fit" : "Zoom",
                        variant: "secondary",
                        compact: true,
                        onPress: GalleryMessage.Zoom(),
                      })
                    : null,
                  ActionButton(h, {
                    label: "Share",
                    variant: "secondary",
                    compact: true,
                    onPress: GalleryMessage.ShareUrl({
                      url: resolveServerUrl(baseUrl, current.url),
                      title: labelOf(current, index),
                    }),
                  }),
                  ActionButton(h, {
                    label: "✕",
                    variant: "secondary",
                    compact: true,
                    onPress: GalleryMessage.Close(),
                  }),
                ),
              h.view.style({ flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: "#000000" }).children(
                current.kind === "image"
                  ? zoom
                    ? h.scroll
                        .prop("horizontal", true)
                        .style({ flex: 1, width: "100%" })
                        .children(
                          h.scroll.children(
                            Pressable(h, { onPress: GalleryMessage.Zoom() }).children(
                              Image(h, { source: resolveServerUrl(baseUrl, current.url) }).style({
                                width: 820,
                                height: 820,
                                resizeMode: "contain",
                              }),
                            ),
                          ),
                        )
                    : Pressable(h, { onPress: GalleryMessage.Zoom() })
                        .style({ flex: 1, width: "100%", justifyContent: "center", alignItems: "center" })
                        .children(
                          Image(h, { source: resolveServerUrl(baseUrl, current.url) }).style({
                            width: "100%",
                            height: "100%",
                            resizeMode: "contain",
                          }),
                        )
                  : WebEmbed(h, {
                      key: `vid-focus-${current.id}`,
                      uri: videoDataHtmlUri(resolveServerUrl(baseUrl, current.url), {
                        muted: false,
                        autoplay: true,
                        loop: false,
                        controls: true,
                        cover: false,
                      }),
                    }).style({ flex: 1, width: "100%", height: "100%" }),
              ),
              current.caption || current.kind !== "image"
                ? h.view
                    .style({
                      paddingHorizontal: 16,
                      paddingVertical: 10,
                      borderTopWidth: 1,
                      borderColor: colors.border,
                      gap: 6,
                    })
                    .children(
                      current.caption
                        ? h.text.style({ color: colors.ink, fontSize: 14, lineHeight: 20 }).children(current.caption)
                        : null,
                      current.kind !== "image"
                        ? h.view.style({ ...rowStyle, justifyContent: "space-between" }).children(
                            h.text
                              .style({ color: colors.muted, fontSize: 12 })
                              .children(
                                current.kind === "reel" ? "Reel video" : "Video attachment",
                              ),
                            Link(h, { href: resolveServerUrl(baseUrl, current.url) }).children(
                              h.text
                                .style({ color: colors.accent, fontSize: 13, fontWeight: "700" })
                                .children("Open externally ↗"),
                            ),
                          )
                        : null,
                    )
                : null,
              multiple
                ? h.view
                    .style({
                      ...rowStyle,
                      justifyContent: "space-between",
                      paddingHorizontal: 16,
                      paddingVertical: 12,
                      borderTopWidth: 1,
                      borderColor: colors.border,
                    })
                    .children(
                      ActionButton(h, {
                        label: "‹ Previous",
                        variant: "secondary",
                        compact: true,
                        disabled: index === 0,
                        onPress: GalleryMessage.Open({ index: index - 1 }),
                      }),
                      h.view.style({ ...rowStyle, gap: 6 }).children(
                        ...items.map((it, di) =>
                          h.view
                            .key(it.id)
                            .style({
                              width: di === index ? 16 : 6,
                              height: 6,
                              borderRadius: 3,
                              backgroundColor: di === index ? colors.accent : colors.border,
                            }),
                        ),
                      ),
                      ActionButton(h, {
                        label: "Next ›",
                        variant: "secondary",
                        compact: true,
                        disabled: index === items.length - 1,
                        onPress: GalleryMessage.Open({ index: index + 1 }),
                      }),
                    )
                : null,
            ),
          )
        : null,
    )
  },
})

export const MediaGallery = <M>(
  h: Native.H<M>,
  post: { readonly id: string; readonly media?: ReadonlyArray<Media> | undefined },
  baseUrl: string = defaultBaseUrl(),
) =>
  post.media?.length
    ? GalleryComponent(h, { key: `gallery-${post.id}`, props: { postId: post.id, items: post.media, baseUrl } })
    : null
