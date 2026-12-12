import { Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import { ErrorNotice, LoadingRows, PageHeader } from "../components/PageHeader.ts";
import { relativeTime } from "../domain/Feed.ts";
import { GetWalkthroughs } from "../queries/Walkthroughs.ts";
import { postHref } from "../routes.ts";

const Message = UiSchema.TaggedEnum({ Search: { text: Schema.String } });

export const WalkthroughsPage = Html.component({
  name: "WalkthroughsPage",
  props: Schema.Struct({ now: Schema.Number }),
  model: Schema.Struct({ text: Schema.String }),
  message: Message,
  queries: { items: { query: GetWalkthroughs, args: () => ({}) } },
}).make({
  init: () => ({ text: "" }),
  update: { Search: ($, { text }) => $.evolve({ text }) },
  head: () => [Head.title("Walkthroughs")],
  view: (h, model) => h.div(
    PageHeader(h, { title: "Walkthroughs", back: true }),
    AsyncResult.match(h.queries.items, {
      onInitial: () => LoadingRows(h),
      onFailure: ({ cause }) => ErrorNotice(h, "Couldn't load walkthroughs.", String(cause)),
      onSuccess: ({ value }) => {
        const q = model.text.trim().toLowerCase();
        const items = value.filter(item => (item.title + " " + item.summary).toLowerCase().includes(q));
        return h.div(
          value.length > 0 && h.div.class("border-b border-border p-3").children(
            h.input.class("w-full rounded-full bg-hover px-4 py-2 text-[15px]")
              .attrs({ type: "search", placeholder: "Search walkthroughs", "aria-label": "Search walkthroughs" })
              .value(model.text).on("input", ({ value }) => Message.Search({ text: value }))),
          items.length === 0 && h.p.class("px-6 py-12 text-center text-muted-foreground").children(
            q ? "No matching walkthroughs." : "Reply “Show me how this works” to a post. Your diagrams will appear here."),
          items.map(item => h.a.key(item.postId).class("block space-y-1 border-b border-border px-4 py-4 hover:bg-hover")
            .attr("href", postHref(item.postId)).children(
              h.div.class("flex items-center gap-2 text-[13px] text-muted-foreground").children(
                !item.seen && h.span.class("font-bold text-accent").children("New"),
                `${item.steps} steps · ${relativeTime(item.createdAt, h.props.now)}`),
              h.h2.class("font-bold wrap-anywhere").children(item.title),
              h.p.class("line-clamp-2 text-sm wrap-anywhere text-muted-foreground").children(item.summary))),
        );
      },
    }),
  ),
});
