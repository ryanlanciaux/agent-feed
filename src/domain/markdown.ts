import { Markdown, MarkdownParser } from "@effect/ui/html";
import * as Option from "effect/Option";

import { tokenizeBody } from "./Feed.ts";

const ATX_HEADING = /(^|\n)\s{0,3}#{1,6} /;
const FENCE = /(^|\n)\s{0,3}(```|~~~)/;
const BLOCKQUOTE = /(^|\n)\s{0,3}> /;
const LIST = /(^|\n)\s{0,3}(?:[-*+]|\d+\.) /;
const TASK = /(^|\n)\s{0,3}(?:[-*+]|\d+\.) \[[ xX]\](?: |$)/;
const RULE = /(^|\n)\s{0,3}(?:-{3,}|\*{3,}|_{3,}) *(?:\n|$)/;
const TABLE = /(^|\n)\s*\|.+\|/;
const LINK = /\[[^\]]+\]\([^)\s]+\)/;
const INLINE_CODE = /`[^`\n]+`/;
const BOLD = /\*\*[^*\n]+\*\*|__[^_\n]+__/;
const STRIKE = /~~[^~\n]+~~/;
const ITALIC_STAR = /(^|[^\w*])\*[^*\s]([^*\n]*[^*\s])?\*(?!\w)/;
const ITALIC_UNDER = /(^|[^\w_])_[^_\s]([^_\n]*[^_\s])?_(?!\w)/;

export const looksLikeMarkdown = (body: string): boolean =>
  ATX_HEADING.test(body) ||
  FENCE.test(body) ||
  BLOCKQUOTE.test(body) ||
  TASK.test(body) ||
  LIST.test(body) ||
  RULE.test(body) ||
  TABLE.test(body) ||
  LINK.test(body) ||
  INLINE_CODE.test(body) ||
  BOLD.test(body) ||
  STRIKE.test(body) ||
  ITALIC_STAR.test(body) ||
  ITALIC_UNDER.test(body);

export const displayUrl = (url: string): string => url.replace(/^https?:\/\//, "");

export const mentionHref = (handle: string): string => `/u/${handle}`;

export const escapeHtml = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const safeHref = (href: string): string | null => {
  const trimmed = href.trim();
  if (trimmed === "" || /\s/.test(trimmed) || trimmed.startsWith("//") || trimmed.includes("\\")) return null;
  if (!Markdown.isAllowedUrl(trimmed)) return null;
  return trimmed;
};

const FENCE_OPEN = /^( {0,3})(```+|~~~+)/;
const FENCE_CLOSE = /^( {0,3})(```+|~~~+)[ \t]*$/;

const mapOutsideFences = (source: string, transform: (text: string) => string): string => {
  const lines = source.split("\n");
  const out: string[] = [];
  let fenceChar: string | null = null;
  let fenceLen = 0;
  let chunk: string[] = [];
  const flush = (code: boolean): void => {
    if (chunk.length === 0) return;
    const text = chunk.join("\n");
    out.push(code ? text : transform(text));
    chunk = [];
  };
  for (const line of lines) {
    if (fenceChar === null) {
      const open = FENCE_OPEN.exec(line);
      if (open !== null) {
        flush(false);
        fenceChar = open[2]![0]!;
        fenceLen = open[2]!.length;
        chunk.push(line);
      } else {
        chunk.push(line);
      }
    } else {
      chunk.push(line);
      const close = FENCE_CLOSE.exec(line);
      if (close !== null && close[2]![0] === fenceChar && close[2]!.length >= fenceLen) {
        flush(true);
        fenceChar = null;
        fenceLen = 0;
      }
    }
  }
  flush(fenceChar !== null);
  return out.join("\n");
};

const mapOutsideInlineCode = (text: string, transform: (text: string) => string): string => {
  const re = /(`+)([\s\S]*?)\1/g;
  let last = 0;
  let out = "";
  for (const match of text.matchAll(re)) {
    const index = match.index;
    out += transform(text.slice(last, index)) + match[0];
    last = index + match[0].length;
  }
  return out + transform(text.slice(last));
};

const rewriteTaskLists = (text: string): string =>
  text.replace(/^([ \t]*(?:[-*+]|\d+[.)])[ \t]+)\[([ xX])\][ \t]*/gm, (_all, lead: string, mark: string) =>
    `${lead}${mark === " " ? "☐" : "☑"} `,
  );

const decodeMdUrl = (url: string): string => url.replace(/^<|>$/g, "").replace(/\\(.)/g, "$1");

const takeMarkdownLink = (
  text: string,
  start: number,
): { readonly end: number; readonly image: boolean; readonly label: string; readonly url: string } | null => {
  const image = text.startsWith("![", start);
  if (!image && text[start] !== "[") return null;
  const labelStart = image ? start + 2 : start + 1;
  const labelEnd = text.indexOf("]", labelStart);
  if (labelEnd < 0 || text[labelEnd + 1] !== "(") return null;
  let cursor = labelEnd + 2;
  while (cursor < text.length && /\s/.test(text[cursor]!)) cursor += 1;
  let url: string;
  if (text[cursor] === "<") {
    const close = text.indexOf(">", cursor + 1);
    if (close < 0) return null;
    url = text.slice(cursor + 1, close);
    cursor = close + 1;
  } else {
    const urlStart = cursor;
    let depth = 0;
    while (cursor < text.length) {
      const char = text[cursor]!;
      if (char === "(") depth += 1;
      else if (char === ")") {
        if (depth === 0) break;
        depth -= 1;
      } else if (/\s/.test(char) && depth === 0) break;
      cursor += 1;
    }
    url = text.slice(urlStart, cursor);
  }
  while (cursor < text.length && /\s/.test(text[cursor]!)) cursor += 1;
  if (text[cursor] === '"' || text[cursor] === "'") {
    const quote = text[cursor]!;
    const endQuote = text.indexOf(quote, cursor + 1);
    if (endQuote < 0) return null;
    cursor = endQuote + 1;
    while (cursor < text.length && /\s/.test(text[cursor]!)) cursor += 1;
  }
  if (text[cursor] !== ")") return null;
  return { end: cursor + 1, image, label: text.slice(labelStart, labelEnd), url };
};

const rewriteUnsafeLinks = (text: string): string => {
  let out = "";
  let last = 0;
  let index = 0;
  while (index < text.length) {
    const start = text[index] === "!" || text[index] === "[" ? index : -1;
    const taken = start === -1 ? null : takeMarkdownLink(text, start);
    if (taken === null) {
      index += 1;
      continue;
    }
    if (safeHref(decodeMdUrl(taken.url)) === null) {
      out += text.slice(last, start) + (taken.image ? (taken.label === "" ? "image" : taken.label) : taken.label);
      last = taken.end;
    }
    index = taken.end;
  }
  out += text.slice(last);
  return out.replace(/<([a-z][a-z0-9+.-]*:[^>\s]+)>/gi, (all, url: string) => (safeHref(url) === null ? url : all));
};

const AUTO_LINK = /^<(https?:|mailto:|tel:)/i;

const escapeRawHtml = (text: string): string => {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "<" && !AUTO_LINK.test(text.slice(i))) out += "\\<";
    else out += text[i];
  }
  return out;
};

export const prepareMarkdown = (source: string): string =>
  mapOutsideFences(source, (chunk) => {
    const tasks = rewriteTaskLists(chunk);
    return mapOutsideInlineCode(tasks, (text) => escapeRawHtml(rewriteUnsafeLinks(text)));
  });

export const parsePostMarkdown = (body: string): Markdown.Document | null => {
  try {
    return MarkdownParser.parseMarkdown(prepareMarkdown(body));
  } catch {
    return null;
  }
};

export type MentionPart =
  | { readonly _tag: "Text"; readonly text: string }
  | { readonly _tag: "Mention"; readonly handle: string };

export const splitMentions = (text: string): ReadonlyArray<MentionPart> => {
  const pattern = /(^|[^\w@/])@([A-Za-z0-9_-]{1,32})/g;
  const parts: MentionPart[] = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const lead = match[1] ?? "";
    const index = match.index;
    if (index > last) parts.push({ _tag: "Text", text: text.slice(last, index) });
    if (lead !== "") parts.push({ _tag: "Text", text: lead });
    parts.push({ _tag: "Mention", handle: match[2] ?? "" });
    last = index + match[0].length;
  }
  if (last < text.length) parts.push({ _tag: "Text", text: text.slice(last) });
  return parts;
};

const mentionHtml = (text: string): string =>
  text
    .split("\n")
    .map((line) =>
      splitMentions(line)
        .map((part) =>
          part._tag === "Mention"
            ? `<a href="${escapeHtml(mentionHref(part.handle))}">@${escapeHtml(part.handle)}</a>`
            : escapeHtml(part.text),
        )
        .join(""),
    )
    .join("<br>");

const inlineHtml = (nodes: ReadonlyArray<Markdown.Inline>): string =>
  nodes
    .map((node) => {
      switch (node._tag) {
        case "Text":
          return mentionHtml(node.value);
        case "InlineCode":
          return `<code>${escapeHtml(node.value)}</code>`;
        case "HardBreak":
          return "<br>";
        case "Emphasis":
          return `<em>${inlineHtml(node.content)}</em>`;
        case "Strong":
          return `<strong>${inlineHtml(node.content)}</strong>`;
        case "Strikethrough":
          return `<del>${inlineHtml(node.content)}</del>`;
        case "Link": {
          const href = safeHref(node.url);
          return href === null
            ? inlineHtml(node.content)
            : `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${inlineHtml(node.content)}</a>`;
        }
        case "Image": {
          const href = safeHref(node.url);
          const label = node.alt === "" ? node.url : node.alt;
          return href === null
            ? escapeHtml(label)
            : `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;
        }
      }
    })
    .join("");

const blocksHtml = (blocks: ReadonlyArray<Markdown.Block>): string =>
  blocks
    .map((node) => {
      switch (node._tag) {
        case "Paragraph":
          return `<p>${inlineHtml(node.content)}</p>`;
        case "Heading":
          return `<h${node.level}>${inlineHtml(node.content)}</h${node.level}>`;
        case "List": {
          const tag = node.isOrdered ? "ol" : "ul";
          const start = Option.getOrUndefined(node.startNumber);
          const startAttr = node.isOrdered && start !== undefined && start !== 1 ? ` start="${start}"` : "";
          const items = node.items.map((item) => `<li>${blocksHtml(item.blocks)}</li>`).join("");
          return `<${tag}${startAttr}>${items}</${tag}>`;
        }
        case "CodeBlock":
          return `<pre><code>${escapeHtml(node.value)}</code></pre>`;
        case "Blockquote":
          return `<blockquote>${blocksHtml(node.blocks)}</blockquote>`;
        case "ThematicBreak":
          return "<hr>";
        case "Table": {
          const alignOf = (i: number): string => {
            const align = node.alignments[i];
            return align === "Left" || align === "Center" || align === "Right" ? ` data-align="${align.toLowerCase()}"` : "";
          };
          const row = (r: Markdown.TableRow, header: boolean): string => {
            const tag = header ? "th" : "td";
            return `<tr>${r.cells.map((cell, i) => `<${tag}${alignOf(i)}>${inlineHtml(cell.content)}</${tag}>`).join("")}</tr>`;
          };
          return `<div class="post-table"><table><thead>${row(node.headerRow, true)}</thead><tbody>${node.bodyRows.map((r) => row(r, false)).join("")}</tbody></table></div>`;
        }
        case "Island":
          return blocksHtml(node.blocks);
      }
    })
    .join("");

const plainHtml = (body: string): string => {
  const inner = tokenizeBody(body)
    .map((token) => {
      switch (token._tag) {
        case "Text":
          return escapeHtml(token.text);
        case "Mention":
          return `<a href="${escapeHtml(mentionHref(token.handle))}">@${escapeHtml(token.handle)}</a>`;
        case "Url":
          return `<a href="${escapeHtml(token.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(displayUrl(token.url))}</a>`;
      }
    })
    .join("");
  return `<div class="whitespace-pre-wrap">${inner}</div>`;
};

export const collectTags = (document: Markdown.Document): string[] => {
  const tags: string[] = [];
  const walkInline = (node: Markdown.Inline): void => {
    tags.push(node._tag);
    if ("content" in node) for (const child of node.content) walkInline(child);
  };
  const walkBlock = (node: Markdown.Block): void => {
    tags.push(node._tag);
    switch (node._tag) {
      case "Paragraph":
      case "Heading":
        for (const child of node.content) walkInline(child);
        break;
      case "List":
        for (const item of node.items) for (const child of item.blocks) walkBlock(child);
        break;
      case "Blockquote":
      case "Island":
        for (const child of node.blocks) walkBlock(child);
        break;
      case "Table":
        for (const cell of node.headerRow.cells) for (const child of cell.content) walkInline(child);
        for (const row of node.bodyRows) for (const cell of row.cells) for (const child of cell.content) walkInline(child);
        break;
      default:
        break;
    }
  };
  for (const block of document.blocks) walkBlock(block);
  return tags;
};

export const collectText = (document: Markdown.Document): string[] => {
  const texts: string[] = [];
  const walkInline = (node: Markdown.Inline): void => {
    if (node._tag === "Text" || node._tag === "InlineCode") texts.push(node.value);
    if (node._tag === "Image") texts.push(node.alt === "" ? node.url : node.alt);
    if ("content" in node) for (const child of node.content) walkInline(child);
  };
  const walkBlock = (node: Markdown.Block): void => {
    switch (node._tag) {
      case "Paragraph":
      case "Heading":
        for (const child of node.content) walkInline(child);
        break;
      case "List":
        for (const item of node.items) for (const child of item.blocks) walkBlock(child);
        break;
      case "Blockquote":
      case "Island":
        for (const child of node.blocks) walkBlock(child);
        break;
      case "Table":
        for (const cell of node.headerRow.cells) for (const child of cell.content) walkInline(child);
        for (const row of node.bodyRows) for (const cell of row.cells) for (const child of cell.content) walkInline(child);
        break;
      case "CodeBlock":
        texts.push(node.value);
        break;
      default:
        break;
    }
  };
  for (const block of document.blocks) walkBlock(block);
  return texts;
};

export const renderPostBodyHtml = (body: string): string => {
  if (!looksLikeMarkdown(body)) return plainHtml(body);
  const document = parsePostMarkdown(body);
  if (document === null) return plainHtml(body);
  return `<div class="post-body">${blocksHtml(document.blocks)}</div>`;
};
