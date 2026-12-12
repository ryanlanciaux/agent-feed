import type { Html } from "@effect/ui/html";
import { Markdown } from "@effect/ui/html";
import * as Option from "effect/Option";

import { tokenizeBody } from "../domain/Feed.ts";
import { displayUrl, looksLikeMarkdown, parsePostMarkdown, safeHref, splitMentions } from "../domain/markdown.ts";
import { profileHref } from "../routes.ts";


const isTaskItem = (item: Markdown.ListItem): boolean => {
  const first = item.blocks[0];
  if (first === undefined || first._tag !== "Paragraph") return false;
  const inline = first.content[0];
  return inline !== undefined && inline._tag === "Text" && /^[☐☑]/.test(inline.value);
};

const linkClass = "pointer-events-auto relative z-10 text-accent hover:underline";

const renderTokens = <M>(h: Html.H<M>, body: string) =>
  tokenizeBody(body).map((token) => {
    switch (token._tag) {
      case "Text":
        return token.text;
      case "Mention":
        return h.a.class(linkClass).attr("href", profileHref(token.handle)).children(`@${token.handle}`);
      case "Url":
        return h.a.class(linkClass).attrs({ href: token.url, target: "_blank", rel: "noopener noreferrer" }).children(displayUrl(token.url));
    }
  });

const renderMentionText = <M>(h: Html.H<M>, value: string) => {
  const lines = value.split("\n");
  const parts: Array<unknown> = [];
  lines.forEach((line, lineIndex) => {
    if (lineIndex > 0) parts.push(h.br);
    for (const part of splitMentions(line)) {
      if (part._tag === "Text") parts.push(part.text);
      else parts.push(h.a.class(linkClass).attr("href", profileHref(part.handle)).children(`@${part.handle}`));
    }
  });
  if (parts.length === 1 && typeof parts[0] === "string") return parts[0];
  return h.span.children(parts as never);
};

export const PostBody = <M>(h: Html.H<M>, body: string, className: string) => {
  if (!looksLikeMarkdown(body)) {
    return h.div.class("whitespace-pre-wrap break-words", className).children(renderTokens(h, body));
  }
  const document = parsePostMarkdown(body);
  if (document === null) {
    return h.div.class("whitespace-pre-wrap break-words", className).children(renderTokens(h, body));
  }
  return Markdown.view(h, document, {
    views: {
      Text: (textH, { value }) => renderMentionText(textH, value),
      Link: (linkH, link, content) => {
        const href = safeHref(link.url);
        const title = Option.getOrUndefined(link.title);
        return href === null
          ? linkH.span.children(content)
          : linkH.a
              .class(linkClass)
              .attrs(title !== undefined ? { href, target: "_blank", rel: "noopener noreferrer", title } : { href, target: "_blank", rel: "noopener noreferrer" })
              .children(content);
      },
      Image: (imageH, image) => {
        const href = safeHref(image.url);
        const label = image.alt === "" ? image.url : image.alt;
        return href === null
          ? imageH.span.children(label)
          : imageH.a.class(linkClass).attrs({ href, target: "_blank", rel: "noopener noreferrer" }).children(label);
      },
      Table: (tableH, _table, headerRow, bodyRows) =>
        tableH.div.class("post-table").children(
          tableH.table.children(tableH.thead.children(headerRow), tableH.tbody.children(bodyRows)),
        ),
      ListItem: (itemH, item, blocks) =>
        itemH.li.class(isTaskItem(item) && "post-task-item").children(blocks),
    },
  }).class("post-body break-words", className);
};
