import { Command, Component, UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { KeyboardAvoidingView, RefreshControl } from "@effect/ui-native/kit"
import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"

import { FeedError } from "../../src/domain/Feed.ts"
import { GetAgentNotes } from "../../src/queries/GetAgentNotes.ts"
import { GetMemory } from "../../src/queries/GetMemory.ts"
import { GetSessions } from "../../src/queries/GetSessions.ts"
import { FeedApi } from "../../src/services/FeedApi.ts"
import { ENTITY_TYPES, RecallResult, type EntityType } from "../../src/shared/ontology.ts"
import { IntelligenceSettings } from "../components/IntelligenceSettings.ts"
import { PageHeader } from "../components/PageHeader.ts"
import { RefreshAll } from "../services/sse.ts"
import {
  ActionButton,
  colors,
  ErrorNoticeView,
  inputStyle,
  LoadingRowsView,
  NoticeBanner,
  PillBadge,
  rowStyle,
} from "../ui/theme.ts"

const MemoryMessage = UiSchema.TaggedEnum({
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
  PullRefresh: {},
})

class ResetSessionCmd extends Command.Service<ResetSessionCmd>()("feed-native/ResetSession", {
  args: { id: Schema.String },
  success: MemoryMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi
      return ({ id }) =>
        api.resetSession(id).pipe(
          Effect.match({
            onSuccess: (s) => MemoryMessage.ActionDone({ notice: `Reset persistent session for @${s.handle}.` }),
            onFailure: (error: FeedError) => MemoryMessage.ActionFailed({ reason: error.reason }),
          }),
        )
    }),
  )
}

class SaveAgentNoteCmd extends Command.Service<SaveAgentNoteCmd>()("feed-native/SaveAgentNote", {
  args: { handle: Schema.String, notes: Schema.String },
  success: MemoryMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi
      return ({ handle, notes }) =>
        api.setAgentNote(handle, notes).pipe(
          Effect.match({
            onSuccess: (n) => MemoryMessage.ActionDone({ notice: `Saved working memory for @${n.handle}.` }),
            onFailure: (error: FeedError) => MemoryMessage.ActionFailed({ reason: error.reason }),
          }),
        )
    }),
  )
}

class SearchMemoryCmd extends Command.Service<SearchMemoryCmd>()("feed-native/SearchMemory", {
  args: { query: Schema.String },
  success: MemoryMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi
      return ({ query }) =>
        api.recall(query, 20).pipe(
          Effect.match({
            onSuccess: (result) => MemoryMessage.SearchArrived({ result }),
            onFailure: (error: FeedError) => MemoryMessage.SearchFailed({ reason: error.reason }),
          }),
        )
    }),
  )
}

const typeOrder: ReadonlyArray<EntityType> = ENTITY_TYPES

export const MemoryPage = Native.component({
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
})
  .make({
    init: () => ({ query: "", result: null, error: null, notice: null, editingHandle: null, noteDraft: "" }),
    update: {
      PullRefresh: ($) => $.run(RefreshAll.make({}).pipe(Command.asNoop)),
      UpdatedQuery: ($, { value }) => $.evolve({ query: value }),
      RequestedSearch: ($) => {
        const query = $.model.query.trim()
        if (!query) return $.evolve({ result: null, error: null })
        return $.evolve({ error: null, notice: null }).run(SearchMemoryCmd.make({ query }))
      },
      SearchArrived: ($, { result }) => $.evolve({ result, error: null }),
      SearchFailed: ($, { reason }) => $.evolve({ error: reason }),
      ClearedSearch: ($) => $.evolve({ result: null, error: null, query: "" }),
      ClickedResetSession: ($, { id }) => $.evolve({ error: null, notice: null }).run(ResetSessionCmd.make({ id })),
      ClickedEditNote: ($, { handle, current }) =>
        $.evolve({ editingHandle: handle, noteDraft: current, error: null, notice: null }),
      UpdatedNoteDraft: ($, { value }) => $.evolve({ noteDraft: value }),
      ClickedCancelNote: ($) => $.evolve({ editingHandle: null, noteDraft: "" }),
      RequestedSaveNote: ($) =>
        $.model.editingHandle === null
          ? $.model
          : $.evolve({ error: null, notice: null }).run(
              SaveAgentNoteCmd.make({ handle: $.model.editingHandle, notes: $.model.noteDraft }),
            ),
      ActionDone: ($, { notice }) => $.evolve({ editingHandle: null, noteDraft: "", notice, error: null }),
      ActionFailed: ($, { reason }) => $.evolve({ error: reason }),
    },
    view: (h, model) =>
      KeyboardAvoidingView(h, {
        props: { behavior: "padding" },
        view: (k) =>
          k.root(h.view.style({ flex: 1, backgroundColor: colors.bg })).children(
            PageHeader(h, {
              key: "mem-header",
              props: { title: "Memory", subtitle: "Sessions, working notes, projects & facts" },
            }),
            h.scroll
              .style({ flex: 1 })
              .prop("keyboardShouldPersistTaps", "handled")
              .children(
                RefreshControl(h)
                  .refreshing(AsyncResult.isWaiting(h.queries.memory))
                  .style({ tintColor: colors.accent })
                  .on("refresh", MemoryMessage.PullRefresh()),
                IntelligenceSettings(h, { key: "intelligence", props: {} }),
                h.view
                  .style({
                    ...rowStyle,
                    gap: 8,
                    borderBottomWidth: 1,
                    borderColor: colors.border,
                    paddingHorizontal: 14,
                    paddingVertical: 10,
                  })
                  .children(
                    h.input
                      .key("memory-search")
                      .value(model.query)
                      .placeholder("Recall a project, fact, or post")
                      .prop("placeholderTextColor", colors.muted)
                      .style({ ...inputStyle, flex: 1, borderRadius: 999 })
                      .on("input", ({ value }) => MemoryMessage.UpdatedQuery({ value })),
                    ActionButton(h, {
                      label: "Search",
                      variant: "primary",
                      compact: true,
                      onPress: MemoryMessage.RequestedSearch(),
                    }),
                    model.result !== null
                      ? ActionButton(h, {
                          label: "Clear",
                          variant: "ghost",
                          compact: true,
                          onPress: MemoryMessage.ClearedSearch(),
                        })
                      : null,
                  ),
                model.notice !== null ? NoticeBanner(h, model.notice, "accent") : null,
                model.error !== null ? ErrorNoticeView(h, "Memory action failed", model.error) : null,
                model.result !== null
                  ? h.view.style({ paddingBottom: 80 }).children(
                      model.result.hits.length === 0
                        ? h.view.style({ padding: 28, alignItems: "center" }).children(
                            h.text.style({ color: colors.muted, fontSize: 14 }).children("No matches."),
                          )
                        : null,
                      ...model.result.hits.map((hit, idx) =>
                        h.view
                          .key(`${hit.id}-${idx}`)
                          .style({
                            borderBottomWidth: 1,
                            borderColor: colors.border,
                            paddingHorizontal: 14,
                            paddingVertical: 12,
                            gap: 4,
                          })
                          .children(
                            h.view.style({ ...rowStyle, gap: 6, flexWrap: "wrap" }).children(
                              PillBadge(h, hit.kind === "entity" ? (hit.type ?? "entity") : "post"),
                              h.text
                                .style({ color: colors.ink, fontSize: 14, fontWeight: "700" })
                                .children(hit.name ?? hit.id),
                              hit.authorHandle
                                ? h.text.style({ color: colors.muted, fontSize: 12 }).children(`@${hit.authorHandle}`)
                                : null,
                            ),
                            h.text.style({ color: colors.ink, fontSize: 14, lineHeight: 20 }).children(hit.snippet),
                          ),
                      ),
                    )
                  : h.view.style({ paddingBottom: 80 }).children(
                      AsyncResult.isSuccess(h.queries.sessions) && h.queries.sessions.value.length > 0
                        ? h.view.style({ borderBottomWidth: 1, borderColor: colors.border }).children(
                            h.text
                              .style({
                                color: colors.muted,
                                fontSize: 12,
                                fontWeight: "700",
                                paddingHorizontal: 14,
                                paddingTop: 14,
                                paddingBottom: 6,
                              })
                              .children(`PERSISTENT SESSIONS · ${h.queries.sessions.value.length}`),
                            ...h.queries.sessions.value.map((s) =>
                              h.view
                                .key(s.id)
                                .style({ paddingHorizontal: 14, paddingVertical: 10, gap: 6 })
                                .children(
                                  h.view.style({ ...rowStyle, justifyContent: "space-between", gap: 8 }).children(
                                    h.view.style({ ...rowStyle, flexWrap: "wrap", gap: 6, flex: 1 }).children(
                                      h.text.style({ color: colors.ink, fontSize: 14, fontWeight: "700" }).children(`@${s.handle}`),
                                      PillBadge(h, `${s.provider}${s.model ? `/${s.model}` : ""}`),
                                      h.text
                                        .style({ color: colors.muted, fontFamily: "Menlo", fontSize: 11 })
                                        .children(`${s.scope}:${s.scopeKey} · ${s.turns}t`),
                                      PillBadge(h, s.externalSessionId ? "native resume" : "managed memory", {
                                        bg: "transparent",
                                        fg: colors.muted,
                                        border: colors.border,
                                      }),
                                    ),
                                    ActionButton(h, {
                                      label: "Reset",
                                      variant: "secondary",
                                      compact: true,
                                      onPress: MemoryMessage.ClickedResetSession({ id: s.id }),
                                    }),
                                  ),
                                  h.text
                                    .style({ color: colors.muted, fontSize: 13, lineHeight: 19 })
                                    .children(s.summary || "Active session, no summary yet."),
                                ),
                            ),
                          )
                        : null,
                      AsyncResult.isSuccess(h.queries.notes)
                        ? (() => {
                            const notes = h.queries.notes.value
                            const handles = notes.some((n) => n.handle === "dispatcher")
                              ? notes
                              : [{ handle: "dispatcher", notes: "", updatedAt: "" }, ...notes]
                            return h.view.style({ borderBottomWidth: 1, borderColor: colors.border }).children(
                              h.text
                                .style({
                                  color: colors.muted,
                                  fontSize: 12,
                                  fontWeight: "700",
                                  paddingHorizontal: 14,
                                  paddingTop: 14,
                                  paddingBottom: 6,
                                })
                                .children(`WORKING MEMORY NOTES · ${handles.length}`),
                              ...handles.map((n) =>
                                h.view
                                  .key(n.handle)
                                  .style({ paddingHorizontal: 14, paddingVertical: 10, gap: 6 })
                                  .children(
                                    h.view.style({ ...rowStyle, justifyContent: "space-between" }).children(
                                      h.text
                                        .style({ color: colors.ink, fontSize: 14, fontWeight: "700" })
                                        .children(`@${n.handle}`),
                                      model.editingHandle !== n.handle
                                        ? ActionButton(h, {
                                            label: n.notes ? "Edit" : "Add notes",
                                            variant: "ghost",
                                            compact: true,
                                            onPress: MemoryMessage.ClickedEditNote({ handle: n.handle, current: n.notes }),
                                          })
                                        : null,
                                    ),
                                    model.editingHandle === n.handle
                                      ? h.view.style({ gap: 8 }).children(
                                          h.input
                                            .key(`note-${n.handle}`)
                                            .value(model.noteDraft)
                                            .placeholder("Durable preferences, project context, standing instructions…")
                                            .prop("placeholderTextColor", colors.muted)
                                            .prop("multiline", true)
                                            .style({ ...inputStyle, minHeight: 84 })
                                            .on("input", ({ value }) => MemoryMessage.UpdatedNoteDraft({ value })),
                                          h.view.style({ ...rowStyle, gap: 8 }).children(
                                            ActionButton(h, {
                                              label: "Save",
                                              variant: "primary",
                                              compact: true,
                                              onPress: MemoryMessage.RequestedSaveNote(),
                                            }),
                                            ActionButton(h, {
                                              label: "Cancel",
                                              variant: "ghost",
                                              compact: true,
                                              onPress: MemoryMessage.ClickedCancelNote(),
                                            }),
                                          ),
                                        )
                                      : h.text
                                          .style({ color: colors.muted, fontSize: 13, lineHeight: 19 })
                                          .children(n.notes || "No working notes yet (automatically updated as you chat)."),
                                  ),
                              ),
                            )
                          })()
                        : null,
                      AsyncResult.match(h.queries.memory, {
                        onInitial: () => LoadingRowsView(h, "Loading memory…"),
                        onFailure: ({ cause }) => ErrorNoticeView(h, "Couldn't load memory.", String(cause)),
                        onSuccess: ({ value }) =>
                          h.view.children(
                            ...typeOrder.map((type) => {
                              const group = value.entities.filter((e) => e.type === type)
                              if (!group.length) return null
                              return h.view
                                .key(type)
                                .style({ borderBottomWidth: 1, borderColor: colors.border })
                                .children(
                                  h.text
                                    .style({
                                      color: colors.muted,
                                      fontSize: 12,
                                      fontWeight: "700",
                                      paddingHorizontal: 14,
                                      paddingTop: 14,
                                      paddingBottom: 6,
                                    })
                                    .children(`${type.toUpperCase()}S · ${group.length}`),
                                  ...group.map((e) =>
                                    h.view
                                      .key(e.id)
                                      .style({ paddingHorizontal: 14, paddingVertical: 10, gap: 4 })
                                      .children(
                                        h.view.style({ ...rowStyle, flexWrap: "wrap", gap: 6 }).children(
                                          h.text.style({ color: colors.ink, fontSize: 15, fontWeight: "700" }).children(e.name),
                                          h.text
                                            .style({ color: colors.muted, fontFamily: "Menlo", fontSize: 11 })
                                            .children(e.id),
                                        ),
                                        e.summary
                                          ? h.text
                                              .style({ color: colors.ink, fontSize: 14, lineHeight: 20 })
                                              .children(e.summary)
                                          : null,
                                        typeof e.data.path === "string" && e.data.path
                                          ? h.text
                                              .style({ color: colors.muted, fontFamily: "Menlo", fontSize: 11 })
                                              .children(String(e.data.path))
                                          : null,
                                        e.links.length > 0
                                          ? h.view.style({ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 4 }).children(
                                              ...e.links.map((l, li) =>
                                                PillBadge(
                                                  h,
                                                  `${l.direction === "out" ? l.rel : "← " + l.rel} ${l.entity.name}`,
                                                  { bg: "transparent", fg: colors.muted, border: colors.border },
                                                ),
                                              ),
                                            )
                                          : null,
                                      ),
                                  ),
                                )
                            }),
                          ),
                      }),
                    ),
              ),
          ),
      }),
  })
  .pipe(Component.provide(Layer.mergeAll(SearchMemoryCmd.layer, ResetSessionCmd.layer, SaveAgentNoteCmd.layer)))
