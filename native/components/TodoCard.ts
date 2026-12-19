import { Command, Component, UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { Pressable } from "@effect/ui-native/kit"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"

import { GetTodos } from "../../src/queries/Todos.ts"
import { TodoList, TodoPatch } from "../../src/shared/todos.ts"
import { FeedOrigin } from "../services/config.ts"
import { patchTodo, sendTodoTask, todoHistory } from "../services/extras.ts"
import { SelectPicker } from "../ui/Picker.ts"
import { ActionButton, colors, inputStyle, rowStyle } from "../ui/theme.ts"

const Draft = Schema.Struct({
  action: Schema.Literals(["add", "edit", "rename"]),
  revision: Schema.Number,
  itemId: Schema.String,
  text: Schema.String,
  assignee: Schema.String,
})
const SendTask = Schema.Struct({ revision: Schema.Number, itemId: Schema.String })
const History = Schema.Array(TodoList)

const Message = UiSchema.TaggedEnum({
  Start: { draft: Draft },
  Cancel: {},
  Change: { field: Schema.Literals(["text", "assignee"]), value: Schema.String },
  Send: { task: SendTask },
  Save: { patch: TodoPatch },
  Saved: { list: TodoList },
  ToggleHistory: {},
  ToggleRevision: { rev: Schema.Number },
  Loaded: { history: History },
  Failed: { reason: Schema.String },
})

class TodoRequest extends Command.Service<TodoRequest>()("feed-native/TodoRequest", {
  args: { id: Schema.String, patch: Schema.optionalKey(TodoPatch), task: Schema.optionalKey(SendTask) },
  success: Message,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const base = yield* FeedOrigin
      return ({ id, patch, task }) => {
        if (task) {
          return sendTodoTask(base, id, task).pipe(
            Effect.match({
              onSuccess: (list) => Message.Saved({ list }),
              onFailure: (e) => Message.Failed({ reason: e.reason }),
            }),
          )
        }
        if (patch) {
          return patchTodo(base, id, patch).pipe(
            Effect.match({
              onSuccess: (list) => Message.Saved({ list }),
              onFailure: (e) => Message.Failed({ reason: e.reason }),
            }),
          )
        }
        return todoHistory(base, id).pipe(
          Effect.match({
            onSuccess: (history) => Message.Loaded({ history }),
            onFailure: (e) => Message.Failed({ reason: e.reason }),
          }),
        )
      }
    }),
  )
}

const statuses = { open: "Open", doing: "Doing", done: "Done" } as const
const statusOptions = [
  { value: "open", label: "Open" },
  { value: "doing", label: "Doing" },
  { value: "done", label: "Done" },
]

export const TodoCardNoDeps = Native.component({
  name: "TodoCard",
  props: Schema.Struct({ id: Schema.String }),
  model: Schema.Struct({
    draft: Schema.NullOr(Draft),
    saved: Schema.NullOr(TodoList),
    history: Schema.NullOr(History),
    openRev: Schema.NullOr(Schema.Number),
    busy: Schema.Boolean,
    error: Schema.String,
  }),
  message: Message,
  queries: { lists: { query: GetTodos, args: () => ({}) } },
}).make({
  init: () => ({ draft: null, saved: null, history: null, openRev: null, busy: false, error: "" }),
  update: {
    Start: ($, { draft }) => $.evolve({ draft, error: "" }),
    Cancel: ($) => $.evolve({ draft: null, error: "" }),
    Change: ($, { field, value }) =>
      $.model.draft ? $.evolve({ draft: { ...$.model.draft, [field]: value } }) : $.model,
    Send: ($, { task }) =>
      $.model.busy ? $.model : $.evolve({ busy: true, error: "" }).run(TodoRequest.make({ id: $.props.id, task })),
    Save: ($, { patch }) =>
      $.model.busy || patch.text === ""
        ? $.model
        : $.evolve({ busy: true, error: "" }).run(TodoRequest.make({ id: $.props.id, patch })),
    Saved: ($, { list }) => $.evolve({ busy: false, saved: list, draft: null, history: null, openRev: null }),
    ToggleHistory: ($) =>
      $.model.history
        ? $.evolve({ history: null, openRev: null })
        : $.evolve({ busy: true, error: "" }).run(TodoRequest.make({ id: $.props.id })),
    ToggleRevision: ($, { rev }) => $.evolve({ openRev: $.model.openRev === rev ? null : rev }),
    Loaded: ($, { history }) => $.evolve({ busy: false, history }),
    Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
  },
  view: (h, model) =>
    AsyncResult.match(h.queries.lists, {
      onInitial: () => h.text.style({ color: colors.muted, fontSize: 13, paddingVertical: 6 }).children("Loading list…"),
      onFailure: () => h.text.style({ color: colors.redSoft, fontSize: 13, paddingVertical: 6 }).children("Couldn't load this list."),
      onSuccess: ({ value }) => {
        const live = value.find((list) => list.id === h.props.id)
        if (!live) {
          return h.text.style({ color: colors.muted, fontSize: 13, paddingVertical: 6 }).children("List unavailable.")
        }
        const list =
          model.saved && model.saved.id === live.id && model.saved.revision > live.revision ? model.saved : live
        const { revision, items, pinned, title } = list
        const { draft, busy, history } = model
        const locked = busy || !!draft
        const done = items.filter((item) => item.status === "done").length
        const start = (action: typeof Draft.Type["action"], text = "", itemId = "", assignee = "") =>
          Message.Start({ draft: { action, text, itemId, assignee, revision } })

        const renderEditor = () => {
          if (!draft) return null
          const { action, itemId } = draft
          const text = draft.text.trim()
          const stale = draft.revision !== revision
          const patch: TodoPatch =
            action === "rename"
              ? { action, text, revision: draft.revision }
              : {
                  action,
                  text,
                  revision: draft.revision,
                  assignee: draft.assignee.trim().replace(/^@/, ""),
                  ...(action === "edit" ? { itemId } : {}),
                }
          return h.view
            .style({ borderTopWidth: 1, borderColor: colors.border, paddingTop: 10, gap: 8 })
            .children(
              h.input
                .key(`todo-text-${action}-${itemId}`)
                .value(draft.text)
                .placeholder(action === "rename" ? "List title" : "Task")
                .prop("placeholderTextColor", colors.muted)
                .prop("multiline", action !== "rename")
                .prop("editable", !busy)
                .style({ ...inputStyle, minHeight: action === "rename" ? 42 : 68 })
                .on("input", ({ value: v }) => Message.Change({ field: "text", value: v })),
              action !== "rename"
                ? h.view.style({ gap: 4 }).children(
                    h.input
                      .key(`todo-assignee-${action}-${itemId}`)
                      .value(draft.assignee)
                      .placeholder("@handle (optional)")
                      .prop("placeholderTextColor", colors.muted)
                      .prop("autoCapitalize", "none")
                      .prop("editable", !busy)
                      .style(inputStyle)
                      .on("input", ({ value: v }) => Message.Change({ field: "assignee", value: v })),
                    h.text
                      .style({ color: colors.muted, fontSize: 12 })
                      .children("Assigning saves the name. Use Send to start the task."),
                  )
                : null,
              stale
                ? h.text
                    .style({ color: colors.amber, fontSize: 12 })
                    .children("List updated. Cancel and reopen the editor to use the latest version.")
                : null,
              h.view.style({ ...rowStyle, justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }).children(
                action === "edit"
                  ? ActionButton(h, {
                      label: "Remove",
                      variant: "danger",
                      compact: true,
                      disabled: busy || stale,
                      onPress: Message.Save({ patch: { revision: draft.revision, action: "remove", itemId } }),
                    })
                  : null,
                ActionButton(h, {
                  label: "Cancel",
                  variant: "ghost",
                  compact: true,
                  disabled: busy,
                  onPress: Message.Cancel(),
                }),
                ActionButton(h, {
                  label: action === "add" ? "Add" : "Save",
                  variant: "primary",
                  compact: true,
                  disabled: busy || !text || stale,
                  onPress: Message.Save({ patch }),
                }),
              ),
            )
        }

        return h.view
          .style({
            marginTop: 8,
            borderRadius: 16,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface,
            padding: 12,
            gap: 8,
          })
          .children(
            h.view.style({ ...rowStyle, justifyContent: "space-between", gap: 8, flexWrap: "wrap" }).children(
              h.view.style({ flex: 1, minWidth: 140 }).children(
                h.text.style({ color: colors.ink, fontSize: 16, fontWeight: "700" }).children(title),
                h.text.style({ color: colors.muted, fontSize: 12 }).children(`@${list.owner}`),
              ),
              h.view.style({ ...rowStyle, gap: 6 }).children(
                ActionButton(h, {
                  label: "Rename",
                  variant: "ghost",
                  compact: true,
                  disabled: locked,
                  onPress: start("rename", title),
                }),
                ActionButton(h, {
                  label: pinned ? "Unpin" : "Pin",
                  variant: "secondary",
                  compact: true,
                  disabled: locked,
                  onPress: Message.Save({ patch: { revision, action: "pin", pinned: !pinned } }),
                }),
              ),
            ),
            draft?.action === "rename" ? renderEditor() : null,
            h.view.style({ ...rowStyle, gap: 10 }).children(
              h.text.style({ color: colors.muted, fontSize: 12 }).children(`${done} of ${items.length} done`),
              h.view
                .style({ flex: 1, height: 6, borderRadius: 3, backgroundColor: colors.hover, overflow: "hidden" })
                .children(
                  h.view.style({
                    height: "100%",
                    width: `${Math.round((100 * done) / (items.length || 1))}%`,
                    backgroundColor: colors.accent,
                  }),
                ),
            ),
            ...items.map((item) => {
              const checked = item.status === "done"
              const change = (status: typeof item.status) =>
                Message.Save({ patch: { revision, action: "edit", itemId: item.id, status } })
              return h.view
                .key(item.id)
                .style({ borderTopWidth: 1, borderColor: colors.border, paddingTop: 8, gap: 6 })
                .children(
                  h.view.style({ ...rowStyle, gap: 8, alignItems: "flex-start" }).children(
                    Pressable(h, {
                      onPress: change(checked ? "open" : "done"),
                      props: { disabled: locked, pressedStyle: { opacity: 0.6 } },
                    })
                      .style({
                        width: 24,
                        height: 24,
                        borderRadius: 6,
                        borderWidth: 2,
                        borderColor: checked ? colors.accent : colors.muted,
                        backgroundColor: checked ? colors.accent : "transparent",
                        alignItems: "center",
                        justifyContent: "center",
                        marginTop: 2,
                      })
                      .children(
                        checked
                          ? h.text.style({ color: colors.white, fontSize: 14, fontWeight: "800" }).children("✓")
                          : null,
                      ),
                    h.view.style({ flex: 1, gap: 2 }).children(
                      h.text
                        .style({
                          color: checked ? colors.muted : colors.ink,
                          fontSize: 14,
                          lineHeight: 20,
                          textDecorationLine: checked ? "line-through" : "none",
                        })
                        .children(item.text),
                      item.assignee
                        ? h.text.style({ color: colors.accent, fontSize: 12 }).children(`@${item.assignee}`)
                        : null,
                    ),
                  ),
                  h.view.style({ ...rowStyle, justifyContent: "space-between", gap: 8, paddingLeft: 32, flexWrap: "wrap" }).children(
                    h.view.style({ width: 112 }).children(
                      SelectPicker(h, {
                        key: `status-${item.id}`,
                        props: {
                          title: `Status: ${item.text}`,
                          value: item.status,
                          options: statusOptions,
                          disabled: locked,
                          compact: true,
                        },
                        onEmit: {
                          Selected: ({ value: s }) => change(s === "doing" || s === "done" ? s : "open"),
                        },
                      }),
                    ),
                    h.view.style({ ...rowStyle, gap: 6 }).children(
                      item.assignee && item.status === "open"
                        ? ActionButton(h, {
                            label: `Send to @${item.assignee}`,
                            variant: "primary",
                            compact: true,
                            disabled: locked,
                            onPress: Message.Send({ task: { revision, itemId: item.id } }),
                          })
                        : null,
                      ActionButton(h, {
                        label: "Edit",
                        variant: "ghost",
                        compact: true,
                        disabled: locked,
                        onPress: start("edit", item.text, item.id, item.assignee),
                      }),
                    ),
                  ),
                  draft?.action === "edit" && draft.itemId === item.id ? renderEditor() : null,
                )
            }),
            draft?.action === "add" || (draft?.action === "edit" && !items.some((item) => item.id === draft.itemId))
              ? renderEditor()
              : null,
            h.view
              .style({
                ...rowStyle,
                justifyContent: "space-between",
                borderTopWidth: 1,
                borderColor: colors.border,
                paddingTop: 8,
              })
              .children(
                ActionButton(h, {
                  label: "+ Add task",
                  variant: "ghost",
                  compact: true,
                  disabled: locked,
                  onPress: start("add"),
                }),
                ActionButton(h, {
                  label: history ? "Hide history" : `History · v${revision}`,
                  variant: "ghost",
                  compact: true,
                  disabled: locked,
                  onPress: Message.ToggleHistory(),
                }),
              ),
            model.error
              ? h.text.style({ color: colors.redSoft, fontSize: 13 }).children(model.error)
              : null,
            history
              ? h.view.style({ borderTopWidth: 1, borderColor: colors.border, paddingTop: 8, gap: 8 }).children(
                  history.length === 0
                    ? h.text.style({ color: colors.muted, fontSize: 13 }).children("No revisions yet.")
                    : null,
                  ...history.map((version) => {
                    const expanded = model.openRev === version.revision
                    return h.view
                      .key(String(version.revision))
                      .style({ borderRadius: 10, borderWidth: 1, borderColor: colors.border, padding: 8, gap: 4 })
                      .children(
                        Pressable(h, {
                          onPress: Message.ToggleRevision({ rev: version.revision }),
                          props: { pressedStyle: { opacity: 0.7 } },
                        })
                          .style({ ...rowStyle, justifyContent: "space-between" })
                          .children(
                            h.text
                              .style({ color: colors.ink, fontSize: 13, fontWeight: "700", flex: 1 })
                              .children(`v${version.revision} · ${version.title}${version.pinned ? " · Pinned" : ""}`),
                            h.text.style({ color: colors.muted, fontSize: 12 }).children(expanded ? "▴" : "▾"),
                          ),
                        h.text
                          .style({ color: colors.muted, fontSize: 11 })
                          .children(new Date(version.updatedAt).toLocaleString()),
                        expanded
                          ? h.view.style({ gap: 4, paddingTop: 4 }).children(
                              ...version.items.map((item) =>
                                h.text
                                  .key(item.id)
                                  .style({ color: colors.ink, fontSize: 12 })
                                  .children(
                                    `${statuses[item.status]} · ${item.text}${item.assignee ? ` · @${item.assignee}` : ""}`,
                                  ),
                              ),
                            )
                          : null,
                      )
                  }),
                )
              : null,
          )
      },
    }),
})

export const TodoCard = TodoCardNoDeps.pipe(Component.provide(TodoRequest.layer))
