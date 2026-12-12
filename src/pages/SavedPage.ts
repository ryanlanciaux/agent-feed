import { Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import { ErrorNotice, LoadingRows, PageHeader } from "../components/PageHeader.ts";
import { TodoCard } from "../components/TodoCard.ts";
import { GetTodos } from "../queries/Todos.ts";
import { postHref, walkthroughsHref } from "../routes.ts";

import { GetSaved, PinPost } from "../queries/Saved.ts";
import { GetMemory } from "../queries/GetMemory.ts";

const Tab = Schema.Literals(["Lists", "Artifacts", "Decisions"]);
const Message = UiSchema.TaggedEnum({
  Search: { text: Schema.String }, Select: { tab: Tab },
  Pin: { id: Schema.String, pinned: Schema.Boolean }, Finished: { error: Schema.String },
});

export const SavedPage = Html.component({
  name: "SavedPage",
  props: Schema.Struct({}),
  model: Schema.Struct({ text: Schema.String, tab: Tab, error: Schema.String }),
  message: Message,
  queries: { saved: { query: GetSaved, args: () => ({}) }, memory: { query: GetMemory, args: () => ({}) }, lists: { query: GetTodos, args: () => ({}) } },
}).make({
  init: () => ({ text: "", tab: "Lists" as const, error: "" }),
  update: {
    Search: ($, { text }) => $.evolve({ text }),
    Select: ($, { tab }) => $.evolve({ tab, text: "", error: "" }),
    Pin: ($, { id, pinned }) => $.evolve({ error: "" }).run(PinPost.make({ id, pinned })),
    Finished: ($, { error }) => $.evolve({ error }),
  },
  head: () => [Head.title("Saved")],
  view: (h, model) => h.div(
    PageHeader(h, { title: "Saved", back: true }),
    h.div.class("flex flex-wrap items-center gap-3 border-b border-border p-3").children(
      h.input.class("min-w-0 flex-1 rounded-full bg-hover px-4 py-2 text-base")
        .attrs({ type: "search", placeholder: "Search " + model.tab.toLowerCase(), "aria-label": "Search " + model.tab.toLowerCase() })
        .value(model.text).on("input", ({ value }) => Message.Search({ text: value })),
      h.a.class("py-2 text-sm font-semibold text-accent hover:underline").attr("href", walkthroughsHref).children("Walkthroughs")),
    h.div.class("flex border-b border-border").children((["Lists", "Artifacts", "Decisions"] as const).map(tab =>
      h.button.key(tab).class("flex-1 py-3 text-sm font-bold", tab === model.tab ? "border-b-2 border-accent" : "text-muted-foreground")
        .attr("type","button").on("click", Message.Select({ tab })).children(tab))),
    model.error && ErrorNotice(h, "Could not save", model.error),
    model.tab === "Artifacts" && AsyncResult.match(h.queries.saved, {
      onInitial: () => LoadingRows(h), onFailure: ({ cause }) => ErrorNotice(h, "Could not load saved posts", String(cause)),
      onSuccess: ({ value }) => {
        const rows = value.filter(item => (item.kind + " " + item.title).toLowerCase().includes(model.text.trim().toLowerCase()));
        return h.div(!rows.length && h.p.class("p-5 text-muted-foreground").children("No matching artifacts."),
          rows.map(item => h.div.key(item.id).class("flex items-center gap-2 border-b border-border p-4").children(
            h.a.class("min-w-0 flex-1 hover:text-accent").attr("href",postHref(item.id)).children(
              h.span.class("text-xs text-muted-foreground").children(item.kind, " · ", new Date(item.createdAt).toLocaleDateString()),
              h.p.class("line-clamp-2 wrap-anywhere").children(item.title)),
            h.button.class("p-2 text-sm font-semibold text-accent").attr("type","button")
              .on("click", Message.Pin({ id: item.id, pinned: !item.pinned })).children(item.pinned ? "Unpin" : "Pin"))));
      },
    }),
    model.tab === "Decisions" && AsyncResult.match(h.queries.memory, {
      onInitial: () => LoadingRows(h), onFailure: ({ cause }) => ErrorNotice(h, "Could not load decisions", String(cause)),
      onSuccess: ({ value }) => {
        const rows = value.entities.filter(e => e.type === "decision" && (e.name + " " + e.summary).toLowerCase().includes(model.text.trim().toLowerCase()));
        return h.div(!rows.length && h.p.class("p-5 text-muted-foreground").children("No matching decisions. Ask an agent to remember a decision."),
          rows.map(e => h.div.key(e.id).class("border-b border-border p-4 wrap-anywhere").children(
            h.h3.class("font-bold").children(e.name), h.p.class("text-sm").children(e.summary),
            typeof e.data.sourcePostId === "string" && h.a.class("text-xs text-accent").attr("href",postHref(e.data.sourcePostId)).children("View source"))));
      },
    }),
    model.tab === "Lists" && AsyncResult.match(h.queries.lists, {
      onInitial: () => LoadingRows(h),
      onFailure: ({ cause }) => ErrorNotice(h, "Couldn't load saved lists.", String(cause)),
      onSuccess: ({ value }) => {
        const query = model.text.trim().toLowerCase();
        const lists = value.filter(list => !query ||
          [list.title, list.owner, ...list.items.flatMap(item => [item.text, item.assignee, item.status])]
            .some(field => field.toLowerCase().includes(query)))
          .sort((a, b) => Number(b.pinned) - Number(a.pinned));
        return h.div(
          !lists.length && h.p.class("px-6 py-12 text-center text-muted-foreground").children(
            query ? "No matching lists." : "Your to-do lists from the feed will appear here."),
          lists.map(list => h.article.key(list.id).class("border-b border-border px-3 pt-2 sm:px-4").children(
            TodoCard(h, { key: list.id, props: { id: list.id } }),
            h.a.class("inline-block py-3 text-sm font-semibold text-accent hover:underline")
              .attr("href", postHref(list.postId)).children("View source post →"))),
        );
      },
    }),
  ),
});
