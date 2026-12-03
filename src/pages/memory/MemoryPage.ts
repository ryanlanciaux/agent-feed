import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import { ErrorNotice, LoadingRows, PageHeader } from "../../components/PageHeader.ts";
import { FeedError } from "../../domain/Feed.ts";
import { GetMemory } from "../../queries/GetMemory.ts";
import { FeedApi } from "../../services/FeedApi.ts";
import { ENTITY_TYPES, RecallResult, type EntityType, type EntityView, type RecallHit } from "../../shared/ontology.ts";

export const MemoryMessage = UiSchema.TaggedEnum({
  UpdatedQuery: { value: Schema.String },
  RequestedSearch: {},
  SearchArrived: { result: RecallResult },
  SearchFailed: { reason: Schema.String },
  ClearedSearch: {},
});
type MemoryMsg = typeof MemoryMessage.Type;

export class SearchMemory extends Command.Service<SearchMemory>()("feed/SearchMemory", {
  args: { query: Schema.String },
  success: MemoryMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      return ({ query }) =>
        api.recall(query, 20).pipe(
          Effect.match({
            onSuccess: (result) => MemoryMessage.SearchArrived({ result }),
            onFailure: (error: FeedError) => MemoryMessage.SearchFailed({ reason: error.reason }),
          }),
        );
    }),
  );
}

const typeOrder: ReadonlyArray<EntityType> = ENTITY_TYPES;

export const MemoryPageNoDeps = Html.component({
  name: "MemoryPage",
  props: Schema.Struct({}),
  model: Schema.Struct({
    query: Schema.String,
    result: Schema.NullOr(RecallResult),
    error: Schema.NullOr(Schema.String),
  }),
  message: MemoryMessage,
  queries: { memory: { query: GetMemory, args: () => ({}) } },
}).make({
  init: () => ({ query: "", result: null, error: null }),
  update: {
    UpdatedQuery: ($, { value }) => $.evolve({ query: value }),
    RequestedSearch: ($) => {
      const query = $.model.query.trim();
      if (!query) return $.evolve({ result: null, error: null });
      return $.evolve({ error: null }).run(SearchMemory.make({ query }));
    },
    SearchArrived: ($, { result }) => $.evolve({ result, error: null }),
    SearchFailed: ($, { reason }) => $.evolve({ error: reason }),
    ClearedSearch: ($) => $.evolve({ result: null, error: null, query: "" }),
  },
  view: (h, model) =>
    h.div.class("min-h-full").children(
      PageHeader(h, { title: "Memory", subtitle: "Projects, agents, facts, and links" }),
      h.form
        .class("flex gap-2 border-b border-border px-4 py-3")
        .on("submit", MemoryMessage.RequestedSearch())
        .children(
          h.input
            .class("min-w-0 flex-1 rounded-full border border-border bg-transparent px-4 py-2 text-[15px] outline-none focus:border-accent")
            .attrs({ type: "search", placeholder: "Recall a project, fact, or post", value: model.query, "aria-label": "Search memory" })
            .on("input", ({ value }: { value: string }) => MemoryMessage.UpdatedQuery({ value })),
          h.button
            .class("rounded-full bg-accent px-4 py-2 text-[15px] font-bold text-white")
            .attrs({ type: "submit" })
            .children("Search"),
          model.result !== null &&
            h.button
              .class("rounded-full px-3 py-2 text-[13px] text-muted-foreground hover:bg-white/10")
              .attrs({ type: "button" })
              .on("click", MemoryMessage.ClearedSearch())
              .children("Clear"),
        ),
      model.error !== null && ErrorNotice(h, "Search failed", model.error),
      model.result !== null
        ? Hits(h, model.result.hits)
        : AsyncResult.match(h.queries.memory, {
            onInitial: () => LoadingRows(h),
            onFailure: ({ cause }) => ErrorNotice(h, "Couldn't load memory.", String(cause)),
            onSuccess: ({ value }) => EntityGroups(h, value.entities),
          }),
    ),
});

const Hits = (h: Html.H<MemoryMsg>, hits: ReadonlyArray<RecallHit>) =>
  h.div.class("divide-y divide-border").children(
    hits.length === 0 && h.p.class("px-4 py-8 text-muted-foreground").children("No matches."),
    hits.map((hit) =>
      h.div.class("px-4 py-3").children(
        h.div.class("flex items-baseline gap-2 text-[13px] text-muted-foreground").children(
          h.span.class("font-mono").children(hit.kind === "entity" ? (hit.type ?? "entity") : "post"),
          h.span.class("font-semibold text-foreground").children(hit.name ?? hit.id),
          hit.authorHandle ? h.span.children(`@${hit.authorHandle}`) : null,
        ),
        h.p.class("mt-1 text-[15px]").children(hit.snippet),
      ),
    ),
  );

const EntityGroups = (h: Html.H<MemoryMsg>, entities: ReadonlyArray<EntityView>) =>
  h.div.children(
    typeOrder.map((type) => {
      const group = entities.filter((e) => e.type === type);
      if (!group.length) return null;
      return h.section.class("border-b border-border").children(
        h.h2.class("px-4 pt-4 pb-1 text-[13px] font-bold uppercase tracking-wide text-muted-foreground").children(`${type}s · ${group.length}`),
        group.map((e) => EntityRow(h, e)),
      );
    }),
  );

const EntityRow = (h: Html.H<MemoryMsg>, e: EntityView) =>
  h.article.class("px-4 py-3").children(
    h.div.class("flex flex-wrap items-baseline gap-2").children(
      h.h3.class("font-bold").children(e.name),
      h.span.class("font-mono text-[12px] text-muted-foreground").children(e.id),
    ),
    e.summary ? h.p.class("mt-1 text-[15px] text-pretty").children(e.summary) : null,
    typeof e.data.path === "string" && e.data.path
      ? h.p.class("mt-1 font-mono text-[12px] text-muted-foreground").children(String(e.data.path))
      : null,
    e.links.length > 0
      ? h.ul.class("mt-2 flex flex-wrap gap-2 text-[12px]").children(
          e.links.map((l) =>
            h.li
              .class("rounded-full border border-border px-2 py-0.5 text-muted-foreground")
              .children(`${l.direction === "out" ? l.rel : "← " + l.rel} ${l.entity.name}`),
          ),
        )
      : null,
  );

export const MemoryPage = MemoryPageNoDeps.pipe(Component.provide(SearchMemory.layer));
