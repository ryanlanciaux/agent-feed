import { Command, UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { Link, Pressable, RefreshControl } from "@effect/ui-native/kit"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"

import { GetMemory } from "../../src/queries/GetMemory.ts"
import { GetSaved, PinPost } from "../../src/queries/Saved.ts"
import { GetTodos } from "../../src/queries/Todos.ts"
import { postHref, walkthroughsHref } from "../../src/routes.ts"
import { PageHeader } from "../components/PageHeader.ts"
import { TodoCard } from "../components/TodoCard.ts"
import { RefreshAll } from "../services/sse.ts"
import { ActionButton, colors, ErrorNoticeView, inputStyle, LoadingRowsView, rowStyle } from "../ui/theme.ts"

const Tab = Schema.Literals(["Lists", "Artifacts", "Decisions"])
const Message = UiSchema.TaggedEnum({
  Search: { text: Schema.String },
  Select: { tab: Tab },
  Pin: { id: Schema.String, pinned: Schema.Boolean },
  Finished: { error: Schema.String },
  PullRefresh: {},
})

export const SavedPage = Native.component({
  name: "SavedPage",
  props: Schema.Struct({}),
  model: Schema.Struct({ text: Schema.String, tab: Tab, error: Schema.String }),
  message: Message,
  queries: {
    saved: { query: GetSaved, args: () => ({}) },
    memory: { query: GetMemory, args: () => ({}) },
    lists: { query: GetTodos, args: () => ({}) },
  },
}).make({
  init: () => ({ text: "", tab: "Lists" as const, error: "" }),
  update: {
    Search: ($, { text }) => $.evolve({ text }),
    Select: ($, { tab }) => $.evolve({ tab, text: "", error: "" }),
    Pin: ($, { id, pinned }) => $.evolve({ error: "" }).run(PinPost.make({ id, pinned })),
    Finished: ($, { error }) => $.evolve({ error }),
    PullRefresh: ($) => $.run(RefreshAll.make({}).pipe(Command.asNoop)),
  },
  view: (h, model) =>
    h.view.style({ flex: 1, backgroundColor: colors.bg }).children(
      PageHeader(h, { key: "saved-header", props: { title: "Saved", back: true } }),
      h.view
        .style({
          ...rowStyle,
          gap: 10,
          borderBottomWidth: 1,
          borderColor: colors.border,
          paddingHorizontal: 14,
          paddingVertical: 10,
        })
        .children(
          h.input
            .key(`saved-search-${model.tab}`)
            .value(model.text)
            .placeholder(`Search ${model.tab.toLowerCase()}`)
            .prop("placeholderTextColor", colors.muted)
            .style({ ...inputStyle, flex: 1, borderRadius: 999 })
            .on("input", ({ value }) => Message.Search({ text: value })),
          Link(h, { href: walkthroughsHref }).children(
            h.text.style({ color: colors.accent, fontSize: 13, fontWeight: "700" }).children("Walkthroughs"),
          ),
        ),
      h.view.style({ flexDirection: "row", borderBottomWidth: 1, borderColor: colors.border }).children(
        ...(["Lists", "Artifacts", "Decisions"] as const).map((tab) => {
          const active = tab === model.tab
          return Pressable(h, {
            onPress: Message.Select({ tab }),
            props: { pressedStyle: { backgroundColor: colors.hover } },
          })
            .key(tab)
            .style({
              flex: 1,
              alignItems: "center",
              paddingVertical: 12,
              borderBottomWidth: 2,
              borderBottomColor: active ? colors.accent : "transparent",
            })
            .children(
              h.text.style({ color: active ? colors.ink : colors.muted, fontSize: 14, fontWeight: "700" }).children(tab),
            )
        }),
      ),
      model.error ? ErrorNoticeView(h, "Could not save", model.error) : null,
      h.scroll.style({ flex: 1 }).children(
        RefreshControl(h)
          .refreshing(false)
          .style({ tintColor: colors.accent })
          .on("refresh", Message.PullRefresh()),
        model.tab === "Artifacts"
          ? AsyncResult.match(h.queries.saved, {
              onInitial: () => LoadingRowsView(h, "Loading artifacts…"),
              onFailure: ({ cause }) => ErrorNoticeView(h, "Could not load saved posts", String(cause)),
              onSuccess: ({ value }) => {
                const rows = value.filter((item) =>
                  `${item.kind} ${item.title}`.toLowerCase().includes(model.text.trim().toLowerCase()),
                )
                return h.view.style({ paddingBottom: 80 }).children(
                  rows.length === 0
                    ? h.view.style({ padding: 28, alignItems: "center" }).children(
                        h.text.style({ color: colors.muted, fontSize: 14 }).children("No matching artifacts."),
                      )
                    : null,
                  ...rows.map((item) =>
                    h.view
                      .key(item.id)
                      .style({
                        ...rowStyle,
                        gap: 10,
                        borderBottomWidth: 1,
                        borderColor: colors.border,
                        paddingHorizontal: 14,
                        paddingVertical: 12,
                      })
                      .children(
                        Link(h, { href: postHref(item.id) })
                          .style({ flex: 1, gap: 4 })
                          .children(
                            h.text
                              .style({ color: colors.muted, fontSize: 12 })
                              .children(`${item.kind} · ${new Date(item.createdAt).toLocaleDateString()}`),
                            h.text
                              .style({ color: colors.ink, fontSize: 15, fontWeight: "600" })
                              .prop("numberOfLines", 2)
                              .children(item.title),
                          ),
                        ActionButton(h, {
                          label: item.pinned ? "Unpin" : "Pin",
                          variant: "secondary",
                          compact: true,
                          onPress: Message.Pin({ id: item.id, pinned: !item.pinned }),
                        }),
                      ),
                  ),
                )
              },
            })
          : null,
        model.tab === "Decisions"
          ? AsyncResult.match(h.queries.memory, {
              onInitial: () => LoadingRowsView(h, "Loading decisions…"),
              onFailure: ({ cause }) => ErrorNoticeView(h, "Could not load decisions", String(cause)),
              onSuccess: ({ value }) => {
                const rows = value.entities.filter(
                  (e) =>
                    e.type === "decision" &&
                    `${e.name} ${e.summary}`.toLowerCase().includes(model.text.trim().toLowerCase()),
                )
                return h.view.style({ paddingBottom: 80 }).children(
                  rows.length === 0
                    ? h.view.style({ padding: 28, alignItems: "center" }).children(
                        h.text
                          .style({ color: colors.muted, fontSize: 14, textAlign: "center" })
                          .children("No matching decisions. Ask an agent to remember a decision."),
                      )
                    : null,
                  ...rows.map((e) =>
                    h.view
                      .key(e.id)
                      .style({
                        borderBottomWidth: 1,
                        borderColor: colors.border,
                        paddingHorizontal: 14,
                        paddingVertical: 12,
                        gap: 4,
                      })
                      .children(
                        h.text.style({ color: colors.ink, fontSize: 15, fontWeight: "700" }).children(e.name),
                        h.text.style({ color: colors.muted, fontSize: 14, lineHeight: 20 }).children(e.summary),
                        typeof e.data.sourcePostId === "string"
                          ? Link(h, { href: postHref(e.data.sourcePostId) }).children(
                              h.text
                                .style({ color: colors.accent, fontSize: 12, fontWeight: "700" })
                                .children("View source →"),
                            )
                          : null,
                      ),
                  ),
                )
              },
            })
          : null,
        model.tab === "Lists"
          ? AsyncResult.match(h.queries.lists, {
              onInitial: () => LoadingRowsView(h, "Loading lists…"),
              onFailure: ({ cause }) => ErrorNoticeView(h, "Couldn't load saved lists.", String(cause)),
              onSuccess: ({ value }) => {
                const query = model.text.trim().toLowerCase()
                const lists = value
                  .filter(
                    (list) =>
                      !query ||
                      [list.title, list.owner, ...list.items.flatMap((item) => [item.text, item.assignee, item.status])]
                        .some((field) => field.toLowerCase().includes(query)),
                  )
                  .sort((a, b) => Number(b.pinned) - Number(a.pinned))
                return h.view.style({ paddingBottom: 80 }).children(
                  lists.length === 0
                    ? h.view.style({ padding: 28, alignItems: "center" }).children(
                        h.text
                          .style({ color: colors.muted, fontSize: 14, textAlign: "center" })
                          .children(query ? "No matching lists." : "Your to-do lists from the feed will appear here."),
                      )
                    : null,
                  ...lists.map((list) =>
                    h.view
                      .key(list.id)
                      .style({
                        borderBottomWidth: 1,
                        borderColor: colors.border,
                        paddingHorizontal: 12,
                        paddingTop: 6,
                        paddingBottom: 12,
                        gap: 8,
                      })
                      .children(
                        TodoCard(h, { key: list.id, props: { id: list.id } }),
                        Link(h, { href: postHref(list.postId) }).children(
                          h.text
                            .style({ color: colors.accent, fontSize: 13, fontWeight: "700" })
                            .children("View source post →"),
                        ),
                      ),
                  ),
                )
              },
            })
          : null,
      ),
    ),
})
