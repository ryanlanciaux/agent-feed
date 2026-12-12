import { IntelligenceSettings } from "../../components/IntelligenceSettings.ts";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import { ErrorNotice, LoadingRows, PageHeader } from "../../components/PageHeader.ts";
import { FeedError } from "../../domain/Feed.ts";
import { GetAgentNotes } from "../../queries/GetAgentNotes.ts";
import { GetMemory } from "../../queries/GetMemory.ts";
import { GetSessions } from "../../queries/GetSessions.ts";
import { FeedApi } from "../../services/FeedApi.ts";
import { ENTITY_TYPES, RecallResult, type EntityType, type EntityView, type RecallHit } from "../../shared/ontology.ts";
import type { AgentNote, AgentSession } from "../../shared/sessions.ts";

export const MemoryMessage = UiSchema.TaggedEnum({
  UpdatedQuery: { value: Schema.String },
  RequestedSearch: {},
  SearchArrived: { result: RecallResult },
  SearchFailed: { reason: Schema.String },
  ClearedSearch: {},
  ClickedResetSession: { id: Schema.String },
  ClickedEditNote: { handle: Schema.String, current: Schema.String },
  UpdatedNoteDraft: { value: Schema.String },
  ClickedCancelNote: {},
  RequestedSaveNote: {},
  ActionDone: { notice: Schema.String },
  ActionFailed: { reason: Schema.String },
});
type MemoryMsg = typeof MemoryMessage.Type;

export class ResetSessionCmd extends Command.Service<ResetSessionCmd>()("feed/ResetSession", {
  args: { id: Schema.String },
  success: MemoryMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      return ({ id }) =>
        api.resetSession(id).pipe(
          Effect.match({
            onSuccess: (s) => MemoryMessage.ActionDone({ notice: `Reset persistent session for @${s.handle}.` }),
            onFailure: (error: FeedError) => MemoryMessage.ActionFailed({ reason: error.reason }),
          }),
        );
    }),
  );
}

export class SaveAgentNoteCmd extends Command.Service<SaveAgentNoteCmd>()("feed/SaveAgentNote", {
  args: { handle: Schema.String, notes: Schema.String },
  success: MemoryMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      return ({ handle, notes }) =>
        api.setAgentNote(handle, notes).pipe(
          Effect.match({
            onSuccess: (n) => MemoryMessage.ActionDone({ notice: `Saved working memory for @${n.handle}.` }),
            onFailure: (error: FeedError) => MemoryMessage.ActionFailed({ reason: error.reason }),
          }),
        );
    }),
  );
}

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
    notice: Schema.NullOr(Schema.String),
    editingHandle: Schema.NullOr(Schema.String),
    noteDraft: Schema.String,
  }),
  message: MemoryMessage,
  queries: {
    memory: { query: GetMemory, args: () => ({}) },
    sessions: { query: GetSessions, args: () => ({}) },
    notes: { query: GetAgentNotes, args: () => ({}) },
  },
}).make({
  init: () => ({ query: "", result: null, error: null, notice: null, editingHandle: null, noteDraft: "" }),
  update: {
    UpdatedQuery: ($, { value }) => $.evolve({ query: value }),
    RequestedSearch: ($) => {
      const query = $.model.query.trim();
      if (!query) return $.evolve({ result: null, error: null });
      return $.evolve({ error: null, notice: null }).run(SearchMemory.make({ query }));
    },
    SearchArrived: ($, { result }) => $.evolve({ result, error: null }),
    SearchFailed: ($, { reason }) => $.evolve({ error: reason }),
    ClearedSearch: ($) => $.evolve({ result: null, error: null, query: "" }),
    ClickedResetSession: ($, { id }) => $.evolve({ error: null, notice: null }).run(ResetSessionCmd.make({ id })),
    ClickedEditNote: ($, { handle, current }) => $.evolve({ editingHandle: handle, noteDraft: current, error: null, notice: null }),
    UpdatedNoteDraft: ($, { value }) => $.evolve({ noteDraft: value }),
    ClickedCancelNote: ($) => $.evolve({ editingHandle: null, noteDraft: "" }),
    RequestedSaveNote: ($) =>
      $.model.editingHandle === null
        ? $.model
        : $.evolve({ error: null, notice: null }).run(SaveAgentNoteCmd.make({ handle: $.model.editingHandle, notes: $.model.noteDraft })),
    ActionDone: ($, { notice }) => $.evolve({ editingHandle: null, noteDraft: "", notice, error: null }),
    ActionFailed: ($, { reason }) => $.evolve({ error: reason }),
  },
  view: (h, model) =>
    h.div.class("min-h-full").children(
      PageHeader(h, { title: "Memory", subtitle: "Persistent chat sessions, working notes, projects, and facts" }),
      IntelligenceSettings(h, { key: "intelligence", props: {} }),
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
      model.notice !== null &&
        h.p.class("border-b border-border bg-accent/10 px-4 py-2 text-[13px] text-accent").attr("role", "status").children(model.notice),
      model.error !== null && ErrorNotice(h, "Memory action failed", model.error),
      model.result !== null
        ? Hits(h, model.result.hits)
        : h.div.children(
            AsyncResult.isSuccess(h.queries.sessions) && SessionsSection(h, h.queries.sessions.value),
            AsyncResult.isSuccess(h.queries.notes) && NotesSection(h, h.queries.notes.value, model.editingHandle, model.noteDraft),
            AsyncResult.match(h.queries.memory, {
              onInitial: () => LoadingRows(h),
              onFailure: ({ cause }) => ErrorNotice(h, "Couldn't load memory.", String(cause)),
              onSuccess: ({ value }) => EntityGroups(h, value.entities),
            }),
          ),
    ),
});

const SessionsSection = (h: Html.H<MemoryMsg>, sessions: ReadonlyArray<AgentSession>) =>
  sessions.length > 0 &&
  h.section.class("border-b border-border").children(
    h.h2.class("px-4 pt-4 pb-1 text-[13px] font-bold uppercase tracking-wide text-muted-foreground").children(`persistent sessions · ${sessions.length}`),
    sessions.map((s) =>
      h.article.key(s.id).class("px-4 py-3").children(
        h.div.class("flex items-center justify-between gap-2").children(
          h.div.class("flex flex-wrap items-center gap-2").children(
            h.span.class("font-bold").children(`@${s.handle}`),
            h.span.class("rounded-full bg-white/10 px-2 py-0.5 font-mono text-[11px]").children(`${s.provider}${s.model ? `/${s.model}` : ""}`),
            h.span.class("font-mono text-[12px] text-muted-foreground").children(`${s.scope}:${s.scopeKey} · ${s.turns} turns`),
            h.span
              .class("rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground")
              .children(s.externalSessionId ? "native resume" : "managed memory"),
          ),
          h.button
            .class("rounded-full border border-border px-2.5 py-0.5 text-[12px] font-semibold text-muted-foreground hover:bg-white/10 hover:text-foreground")
            .attrs({ type: "button" })
            .on("click", MemoryMessage.ClickedResetSession({ id: s.id }))
            .children("Reset"),
        ),
        s.summary
          ? h.p.class("mt-1.5 whitespace-pre-wrap text-[13px] leading-5 text-muted-foreground").children(s.summary)
          : h.p.class("mt-1 text-[13px] text-muted-foreground").children("Active session, no summary yet."),
      ),
    ),
  );

const NotesSection = (
  h: Html.H<MemoryMsg>,
  notes: ReadonlyArray<AgentNote>,
  editingHandle: string | null,
  noteDraft: string,
) => {
  const handles = notes.some((n) => n.handle === "dispatcher")
    ? notes
    : [{ handle: "dispatcher", notes: "", updatedAt: "" }, ...notes];
  return h.section.class("border-b border-border").children(
    h.h2.class("px-4 pt-4 pb-1 text-[13px] font-bold uppercase tracking-wide text-muted-foreground").children(`working memory notes · ${handles.length}`),
    handles.map((n) =>
      h.article.key(n.handle).class("px-4 py-3").children(
        h.div.class("flex items-center justify-between gap-2").children(
          h.span.class("font-bold").children(`@${n.handle}`),
          editingHandle !== n.handle &&
            h.button
              .class("rounded-full px-2.5 py-0.5 text-[12px] font-semibold text-accent hover:bg-white/10")
              .attrs({ type: "button" })
              .on("click", MemoryMessage.ClickedEditNote({ handle: n.handle, current: n.notes }))
              .children(n.notes ? "Edit" : "Add notes"),
        ),
        editingHandle === n.handle
          ? h.form.class("mt-2 space-y-2").on("submit", MemoryMessage.RequestedSaveNote()).children(
              h.textarea
                .class("min-h-24 w-full rounded-xl border border-border bg-transparent px-3 py-2 text-[14px] outline-none focus:border-accent")
                .attrs({ rows: "4", placeholder: "Durable preferences, project context, standing instructions..." })
                .prop("value", noteDraft)
                .on("input", ({ value }) => MemoryMessage.UpdatedNoteDraft({ value })),
              h.div.class("flex items-center gap-2").children(
                h.button.class("rounded-full bg-accent px-4 py-1 text-[13px] font-bold text-white").attrs({ type: "submit" }).children("Save"),
                h.button
                  .class("rounded-full px-3 py-1 text-[13px] text-muted-foreground hover:bg-white/10")
                  .attrs({ type: "button" })
                  .on("click", MemoryMessage.ClickedCancelNote())
                  .children("Cancel"),
              ),
            )
          : h.p
              .class("mt-1 whitespace-pre-wrap text-[14px] leading-5 text-muted-foreground")
              .children(n.notes || "No working notes yet (automatically updated as you chat)."),
      ),
    ),
  );
};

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

export const MemoryPage = MemoryPageNoDeps.pipe(
  Component.provide(Layer.mergeAll(SearchMemory.layer, ResetSessionCmd.layer, SaveAgentNoteCmd.layer)),
);
