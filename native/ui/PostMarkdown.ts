import { UiSchema } from "@effect/ui"
import type { Markdown } from "@effect/ui/html"
import * as Native from "@effect/ui-native/Native"
import { Image, Link, Modal, Pressable, SafeArea } from "@effect/ui-native/kit"
import { Schema } from "effect"
import * as Option from "effect/Option"

import { tokenizeBody } from "../../src/domain/Feed.ts"
import { displayUrl, looksLikeMarkdown, mentionHref, parsePostMarkdown, safeHref, splitMentions } from "../../src/domain/markdown.ts"
import { defaultBaseUrl, resolveServerUrl } from "../services/config.ts"
import { ActionButton, colors, rowStyle } from "./theme.ts"

const ImgMsg = UiSchema.TaggedEnum({ Open: {}, Close: {}, Zoom: {} })

const MarkdownImageCard = Native.component({
  name: "MarkdownImage",
  props: Schema.Struct({ url: Schema.String, alt: Schema.String }),
  model: Schema.Struct({ open: Schema.Boolean, zoom: Schema.Boolean }),
  message: ImgMsg,
}).make({
  init: () => ({ open: false, zoom: false }),
  update: {
    Open: ($) => $.evolve({ open: true, zoom: false }),
    Close: ($) => $.evolve({ open: false, zoom: false }),
    Zoom: ($) => $.evolve({ zoom: !$.model.zoom }),
  },
  view: (h, { open, zoom }) => {
    const resolved = resolveServerUrl(defaultBaseUrl(), h.props.url)
    return h.view.children(
      Pressable(h, {
        onPress: ImgMsg.Open(),
        props: { pressedStyle: { opacity: 0.85 } },
      })
        .style({
          width: "100%",
          height: 220,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface,
          overflow: "hidden",
        })
        .children(
          Image(h, { source: resolved }).style({ width: "100%", height: "100%", resizeMode: "contain" }),
        ),
      open
        ? Modal(h, { onRequestClose: ImgMsg.Close(), animationType: "fade" }).children(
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
                    .children(h.props.alt || "Photo"),
                  ActionButton(h, {
                    label: zoom ? "Fit" : "Zoom",
                    variant: "secondary",
                    compact: true,
                    onPress: ImgMsg.Zoom(),
                  }),
                  ActionButton(h, {
                    label: "✕",
                    variant: "secondary",
                    compact: true,
                    onPress: ImgMsg.Close(),
                  }),
                ),
              h.view.style({ flex: 1, justifyContent: "center", alignItems: "center" }).children(
                zoom
                  ? h.scroll
                      .prop("horizontal", true)
                      .style({ flex: 1, width: "100%" })
                      .children(
                        h.scroll.children(
                          Pressable(h, { onPress: ImgMsg.Zoom() }).children(
                            Image(h, { source: resolved }).style({ width: 820, height: 820, resizeMode: "contain" }),
                          ),
                        ),
                      )
                  : Pressable(h, { onPress: ImgMsg.Zoom() })
                      .style({ flex: 1, width: "100%", justifyContent: "center", alignItems: "center" })
                      .children(
                        Image(h, { source: resolved }).style({ width: "100%", height: "100%", resizeMode: "contain" }),
                      ),
              ),
            ),
          )
        : null,
    )
  },
})

interface TextRun {
  readonly text: string
  readonly bold?: boolean
  readonly italic?: boolean
  readonly strike?: boolean
  readonly code?: boolean
  readonly href?: string
  readonly mention?: string
}

const collectInlineRuns = (
  nodes: ReadonlyArray<Markdown.Inline>,
  style: { bold?: boolean; italic?: boolean; strike?: boolean; href?: string } = {},
): Array<TextRun> => {
  const runs: Array<TextRun> = []
  for (const node of nodes) {
    switch (node._tag) {
      case "Text": {
        for (const part of splitMentions(node.value)) {
          if (part._tag === "Mention") {
            runs.push({ ...style, text: `@${part.handle}`, mention: part.handle, href: mentionHref(part.handle) })
          } else if (part.text !== "") {
            runs.push({ ...style, text: part.text })
          }
        }
        break
      }
      case "InlineCode":
        runs.push({ ...style, text: node.value, code: true })
        break
      case "HardBreak":
        runs.push({ text: "\n" })
        break
      case "Emphasis":
        runs.push(...collectInlineRuns(node.content, { ...style, italic: true }))
        break
      case "Strong":
        runs.push(...collectInlineRuns(node.content, { ...style, bold: true }))
        break
      case "Strikethrough":
        runs.push(...collectInlineRuns(node.content, { ...style, strike: true }))
        break
      case "Link": {
        const href = safeHref(node.url)
        runs.push(...collectInlineRuns(node.content, href ? { ...style, href } : style))
        break
      }
      case "Image": {
        const href = safeHref(node.url)
        const label = node.alt || displayUrl(node.url)
        runs.push({ ...style, text: label, ...(href ? { href } : {}) })
        break
      }
    }
  }
  return runs
}

const renderRuns = <M>(
  h: Native.H<M>,
  runs: ReadonlyArray<TextRun>,
  baseSize: number,
  baseColor: string,
  keyPrefix: string,
) => {
  const hasInteractive = runs.some((r) => r.href !== undefined)
  if (!hasInteractive) {
    return h.text
      .key(keyPrefix)
      .style({ color: baseColor, fontSize: baseSize, lineHeight: Math.round(baseSize * 1.42) })
      .children(
        ...runs.map((run, idx) =>
          h.text
            .key(`${keyPrefix}-${idx}`)
            .style({
              color: run.code ? colors.accent : baseColor,
              fontSize: run.code ? Math.max(12, baseSize - 1) : baseSize,
              fontWeight: run.bold ? "700" : "400",
              fontStyle: run.italic ? "italic" : "normal",
              textDecorationLine: run.strike ? "line-through" : "none",
              ...(run.code ? { fontFamily: "Menlo", backgroundColor: colors.surfaceAlt } : {}),
            })
            .children(run.text),
        ),
      )
  }

  // Group contiguous non-link runs and render clickable links/mentions as inline Pressable Link chips.
  const elements: Array<any> = []
  let textBuf: Array<TextRun> = []
  let partIdx = 0

  const flushText = () => {
    if (textBuf.length === 0) return
    const batch = textBuf
    textBuf = []
    const k = `${keyPrefix}-t${partIdx++}`
    elements.push(
      h.text
        .key(k)
        .style({ color: baseColor, fontSize: baseSize, lineHeight: Math.round(baseSize * 1.42) })
        .children(
          ...batch.map((run, idx) =>
            h.text
              .key(`${k}-${idx}`)
              .style({
                color: run.code ? colors.accent : baseColor,
                fontSize: run.code ? Math.max(12, baseSize - 1) : baseSize,
                fontWeight: run.bold ? "700" : "400",
                fontStyle: run.italic ? "italic" : "normal",
                textDecorationLine: run.strike ? "line-through" : "none",
                ...(run.code ? { fontFamily: "Menlo", backgroundColor: colors.surfaceAlt } : {}),
              })
              .children(run.text),
          ),
        ),
    )
  }

  for (const run of runs) {
    if (run.href) {
      flushText()
      const k = `${keyPrefix}-l${partIdx++}`
      elements.push(
        Link(h, { href: run.href })
          .key(k)
          .style({ alignSelf: "flex-start" })
          .children(
            h.text
              .style({
                color: colors.accent,
                fontSize: baseSize,
                lineHeight: Math.round(baseSize * 1.42),
                fontWeight: run.bold || run.mention ? "600" : "400",
                textDecorationLine: run.mention ? "none" : "underline",
              })
              .children(run.text),
          ),
      )
    } else {
      textBuf.push(run)
    }
  }
  flushText()

  return h.view
    .key(keyPrefix)
    .style({ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline" })
    .children(...elements)
}

const renderBlocks = <M>(
  h: Native.H<M>,
  blocks: ReadonlyArray<Markdown.Block>,
  baseSize: number,
  baseColor: string,
  prefix: string,
): Array<any> =>
  blocks.map((block, i) => {
    const key = `${prefix}-b${i}`
    switch (block._tag) {
      case "Paragraph": {
        if (block.content.length === 1 && block.content[0]!._tag === "Image") {
          const img = block.content[0]!
          const href = safeHref(img.url)
          if (href && (/^https?:\/\//i.test(href) || href.startsWith("/api/media/"))) {
            return MarkdownImageCard(h, { key, props: { url: href, alt: img.alt } })
          }
        }
        return renderRuns(h, collectInlineRuns(block.content), baseSize, baseColor, key)
      }
      case "Heading": {
        const sizes = [22, 20, 18, 16, 15, 14]
        const sz = sizes[Math.min(Math.max(block.level - 1, 0), 5)]!
        return renderRuns(h, collectInlineRuns(block.content, { bold: true }), sz, colors.ink, key)
      }
      case "CodeBlock":
        return h.scroll
          .key(key)
          .prop("horizontal", true)
          .style({
            backgroundColor: colors.surface,
            borderWidth: 1,
            borderColor: colors.border,
            borderRadius: 10,
            padding: 10,
          })
          .children(
            h.text
              .style({ color: colors.ink, fontFamily: "Menlo", fontSize: 12, lineHeight: 18 })
              .children(block.value.replace(/\n$/, "")),
          )
      case "Blockquote":
        return h.view
          .key(key)
          .style({
            borderLeftWidth: 3,
            borderColor: colors.accent,
            paddingLeft: 12,
            gap: 4,
          })
          .children(...renderBlocks(h, block.blocks, baseSize, colors.muted, key))
      case "List": {
        const start = Option.getOrElse(block.startNumber, () => 1)
        return h.view
          .key(key)
          .style({ gap: 4, paddingLeft: 4 })
          .children(
            ...block.items.map((item, idx) =>
              h.view
                .key(`${key}-li${idx}`)
                .style({ flexDirection: "row", gap: 8, alignItems: "flex-start" })
                .children(
                  h.text
                    .style({ color: colors.muted, fontSize: baseSize, lineHeight: Math.round(baseSize * 1.42), fontWeight: "700" })
                    .children(block.isOrdered ? `${start + idx}.` : "•"),
                  h.view
                    .style({ flex: 1, gap: 4 })
                    .children(...renderBlocks(h, item.blocks, baseSize, baseColor, `${key}-li${idx}`)),
                ),
            ),
          )
      }
      case "ThematicBreak":
        return h.view.key(key).style({ height: 1, backgroundColor: colors.border, marginVertical: 6 })
      case "Table":
        return h.scroll
          .key(key)
          .prop("horizontal", true)
          .style({
            borderWidth: 1,
            borderColor: colors.border,
            borderRadius: 10,
            backgroundColor: colors.surface,
          })
          .children(
            h.view.children(
              h.view
                .style({ flexDirection: "row", borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceAlt })
                .children(
                  ...block.headerRow.cells.map((cell, ci) =>
                    h.view
                      .key(`th-${ci}`)
                      .style({ minWidth: 96, paddingHorizontal: 10, paddingVertical: 8 })
                      .children(renderRuns(h, collectInlineRuns(cell.content, { bold: true }), 13, colors.ink, `${key}-th-${ci}`)),
                  ),
                ),
              ...block.bodyRows.map((row, ri) =>
                h.view
                  .key(`tr-${ri}`)
                  .style({
                    flexDirection: "row",
                    borderTopWidth: ri === 0 ? 0 : 1,
                    borderColor: colors.border,
                  })
                  .children(
                    ...row.cells.map((cell, ci) =>
                      h.view
                        .key(`td-${ci}`)
                        .style({ minWidth: 96, paddingHorizontal: 10, paddingVertical: 7 })
                        .children(renderRuns(h, collectInlineRuns(cell.content), 13, baseColor, `${key}-tr${ri}-td${ci}`)),
                    ),
                  ),
              ),
            ),
          )
      case "Island":
        return h.view.key(key).style({ gap: 6 }).children(...renderBlocks(h, block.blocks, baseSize, baseColor, key))
    }
  })

const renderPlain = <M>(h: Native.H<M>, body: string, baseSize: number, baseColor: string, keyPrefix: string) => {
  const tokens = tokenizeBody(body)
  const runs: Array<TextRun> = tokens.map((token) => {
    switch (token._tag) {
      case "Text":
        return { text: token.text }
      case "Mention":
        return { text: `@${token.handle}`, mention: token.handle, href: mentionHref(token.handle) }
      case "Url":
        return { text: displayUrl(token.url), href: token.url }
    }
  })
  return renderRuns(h, runs, baseSize, baseColor, keyPrefix)
}

export const PostMarkdownView = <M>(
  h: Native.H<M>,
  body: string,
  opts: { readonly fontSize?: number; readonly color?: string; readonly keyPrefix?: string } = {},
) => {
  const fontSize = opts.fontSize ?? 15
  const color = opts.color ?? colors.ink
  const keyPrefix = opts.keyPrefix ?? "md"
  if (!looksLikeMarkdown(body)) {
    return renderPlain(h, body, fontSize, color, keyPrefix)
  }
  const doc = parsePostMarkdown(body)
  if (doc === null) {
    return renderPlain(h, body, fontSize, color, keyPrefix)
  }
  return h.view.key(keyPrefix).style({ gap: 8 }).children(...renderBlocks(h, doc.blocks, fontSize, color, keyPrefix))
}
