import { UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { Schema } from "effect"

import { Link } from "@effect/ui-native/kit"
import { postHref } from "../../src/routes.ts"
import type { Post } from "../../src/domain/Feed.ts"
import type { ReplyBlock } from "../../src/shared/blocks.ts"
import { ExplainerSection } from "../../src/shared/explainer.ts"
import { PostMarkdownView } from "../ui/PostMarkdown.ts"
import { ActionButton, colors, rowStyle } from "../ui/theme.ts"
import { ExplainerCard } from "./ExplainerCard.ts"
import { MediaGallery } from "./MediaGallery.ts"
import { TodoCard } from "./TodoCard.ts"

const DiffMsg = UiSchema.TaggedEnum({ Select: { index: Schema.Number } })

export const DiffCard = Native.component({
  name: "AnnotatedDiff",
  props: Schema.Struct({ sections: Schema.Array(ExplainerSection) }),
  model: Schema.Struct({ index: Schema.Number }),
  message: DiffMsg,
}).make({
  init: () => ({ index: 0 }),
  update: { Select: ($, { index }) => $.evolve({ index }) },
  view: (h, { index }) => {
    const { sections } = h.props
    const current = sections[index] ?? sections[0]
    if (!current) return h.view
    return h.view
      .style({
        marginTop: 8,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface,
        overflow: "hidden",
      })
      .children(
        h.view
          .style({
            ...rowStyle,
            justifyContent: "space-between",
            backgroundColor: colors.surfaceAlt,
            paddingHorizontal: 12,
            paddingVertical: 8,
            gap: 8,
          })
          .children(
            h.text.style({ color: colors.ink, fontSize: 12, fontWeight: "700", flex: 1 }).children("Annotated diff"),
            h.view.style({ ...rowStyle, gap: 6 }).children(
              sections.length > 1
                ? ActionButton(h, {
                    label: "Prev",
                    variant: "secondary",
                    compact: true,
                    disabled: index <= 0,
                    onPress: DiffMsg.Select({ index: Math.max(0, index - 1) }),
                  })
                : null,
              h.text
                .style({ color: colors.muted, fontSize: 12 })
                .children(`${index + 1} / ${sections.length}`),
              sections.length > 1
                ? ActionButton(h, {
                    label: "Next",
                    variant: "secondary",
                    compact: true,
                    disabled: !sections[index + 1],
                    onPress: DiffMsg.Select({ index: index + 1 }),
                  })
                : null,
            ),
          ),
        h.view.style({ padding: 12, gap: 4 }).children(
          h.text.style({ color: colors.ink, fontSize: 14, fontWeight: "700" }).children(current.heading),
          current.files && current.files.length > 0
            ? h.text
                .style({ color: colors.muted, fontFamily: "Menlo", fontSize: 11 })
                .children(current.files.join(", "))
            : null,
          current.body
            ? h.text.style({ color: colors.ink, fontSize: 13, lineHeight: 19 }).children(current.body)
            : null,
        ),
        current.code
          ? h.scroll
              .prop("horizontal", true)
              .style({ borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.bg, maxHeight: 280 })
              .children(
                h.view.style({ paddingVertical: 6 }).children(
                  ...current.code.split("\n").map((line, i) => {
                    const bg = line.startsWith("+")
                      ? colors.emeraldBg
                      : line.startsWith("-")
                        ? colors.redBg
                        : line.startsWith("@@")
                          ? colors.accentBg
                          : "transparent"
                    const fg = line.startsWith("+")
                      ? colors.emeraldSoft
                      : line.startsWith("-")
                        ? colors.redSoft
                        : line.startsWith("@@")
                          ? colors.accent
                          : colors.ink
                    return h.view
                      .key(String(i))
                      .style({ backgroundColor: bg, paddingHorizontal: 10, paddingVertical: 1 })
                      .children(
                        h.text
                          .style({ color: fg, fontFamily: "Menlo", fontSize: 11, lineHeight: 17 })
                          .children(line || " "),
                      )
                  }),
                ),
              )
          : null,
      )
  },
})

type Source = Pick<Post, "id" | "media" | "blocks">
type Content = ReplyBlock | { readonly type: "explainer"; readonly value: NonNullable<Post["explainer"]> }

export function ReplyBlocksView<M>(
  h: Native.H<M>,
  post: Source,
  defaults: Content[],
  focus = false,
  baseUrl?: string,
) {
  const blocks: Content[] = post.blocks ? [...post.blocks] : defaults
  if (!post.blocks && post.media?.length) blocks.push({ type: "gallery" })
  return blocks.map((block, i) => {
    const key = `${post.id}-blk-${i}`
    switch (block.type) {
      case "markdown": {
        const md = PostMarkdownView(h, block.text, { fontSize: focus ? 17 : 15, keyPrefix: key })
        return focus ? md : Link(h, { href: postHref(post.id) }).key(`${key}-link`).children(md)
      }
      case "todo":
        return TodoCard(h, { key, props: { id: block.id } })
      case "gallery":
        return MediaGallery(h, post, baseUrl)
      case "diff":
        return DiffCard(h, { key, props: { sections: block.sections } })
      case "diagram":
        return ExplainerCard(h, {
          key,
          props: {
            explainer: { ...block, kind: "walkthrough", id: key, postId: post.id, sections: [], createdAt: "" },
            defaultExpanded: focus,
            embedded: true,
          },
        })
      case "explainer":
        return ExplainerCard(h, { key, props: { explainer: block.value, defaultExpanded: focus } })
    }
  })
}

export function PostContentView<M>(
  h: Native.H<M>,
  post: Post,
  body: string,
  focus: boolean,
  baseUrl?: string,
) {
  const blocks: Content[] = []
  const exp = post.explainer
  if (!exp?.steps?.[0]?.svg || body !== `Walkthrough · ${exp.title}`) {
    blocks.push({ type: "markdown", text: body })
  }
  if (exp) {
    const diff = exp.sections.filter((s) => s.language === "diff")
    if (diff.length) blocks.push({ type: "diff", sections: diff })
    const sections = exp.sections.filter((s) => s.language !== "diff")
    if (exp.kind !== "diff" || !diff.length || sections.length) {
      blocks.push({ type: "explainer", value: { ...exp, sections } })
    }
  }
  return ReplyBlocksView(h, post, blocks, focus, baseUrl)
}
