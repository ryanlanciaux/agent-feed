import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import { GetTodos } from "../queries/Todos.ts";
import { TodoList, TodoPatch } from "../shared/todos.ts";

const Draft = Schema.Struct({
  action: Schema.Literals(["add", "edit", "rename"]),
  revision: Schema.Number, itemId: Schema.String, text: Schema.String, assignee: Schema.String,
});
const SendTask = Schema.Struct({ revision: Schema.Number, itemId: Schema.String });
const History = Schema.Array(TodoList);
const Message = UiSchema.TaggedEnum({
  Start: { draft: Draft }, Cancel: {},
  Change: { field: Schema.Literals(["text", "assignee"]), value: Schema.String },
  Send: { task: SendTask }, Save: { patch: TodoPatch }, Saved: { list: TodoList },
  ToggleHistory: {}, Loaded: { history: History }, Failed: { reason: Schema.String },
});

class TodoRequest extends Command.Service<TodoRequest>()("feed/TodoRequest", {
  args: { id: Schema.String, patch: Schema.optionalKey(TodoPatch), task: Schema.optionalKey(SendTask) },
  success: Message, mode: "queue",
}) {
  static readonly layer = this.toLayer(Effect.succeed(({ id, patch, task }) => Effect.tryPromise({
    try: async signal => {
      const path = "/api/todos/" + encodeURIComponent(id);
      const response = task
        ? await fetch(path + "/send", { signal, method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(task) })
        : patch
        ? await fetch(path, { signal, method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) })
        : await fetch(path + "/history", { signal });
      if (response.status === 409) throw new Error("This list changed. Review the latest version and try again.");
      if (!response.ok) {
        const detail: unknown = await response.json().catch(() => null);
        if (detail && typeof detail === "object" && "error" in detail && typeof detail.error === "string") {
          throw new Error(detail.error);
        }
        throw new Error(patch ? "Couldn't save changes. Try again." : "Couldn't load history. Try again.");
      }
      const data: unknown = await response.json();
      return patch || task
        ? Message.Saved({ list: Schema.decodeUnknownSync(TodoList)(data) })
        : Message.Loaded({ history: Schema.decodeUnknownSync(History)(data) });
    },
    catch: error => Message.Failed({ reason: error instanceof Error ? error.message : "Request failed. Try again." }),
  }).pipe(Effect.catch(message => Effect.succeed(message)))));
}

const button = "min-h-10 rounded-lg px-2 text-sm font-semibold text-accent hover:bg-hover disabled:opacity-50";
const field = "block w-full rounded-lg border border-border bg-hover px-3 py-2 text-base";
const statuses = { open: "Open", doing: "Doing", done: "Done" };

export const TodoCard = Html.component({
  name: "TodoCard",
  props: Schema.Struct({ id: Schema.String }),
  model: Schema.Struct({
    draft: Schema.NullOr(Draft), saved: Schema.NullOr(TodoList), history: Schema.NullOr(History),
    busy: Schema.Boolean, error: Schema.String,
  }),
  message: Message,
  queries: { lists: { query: GetTodos, args: () => ({}) } },
}).make({
  init: () => ({ draft: null, saved: null, history: null, busy: false, error: "" }),
  update: {
    Start: ($, { draft }) => $.evolve({ draft, error: "" }),
    Cancel: $ => $.evolve({ draft: null, error: "" }),
    Change: ($, { field, value }) => $.model.draft
      ? $.evolve({ draft: { ...$.model.draft, [field]: value } }) : $.model,
    Send: ($, { task }) => $.model.busy ? $.model :
      $.evolve({ busy: true, error: "" }).run(TodoRequest.make({ id: $.props.id, task })),
    Save: ($, { patch }) => $.model.busy || patch.text === "" ? $.model :
      $.evolve({ busy: true, error: "" }).run(TodoRequest.make({ id: $.props.id, patch })),
    Saved: ($, { list }) => $.evolve({ busy: false, saved: list, draft: null, history: null }),
    ToggleHistory: $ => $.model.history ? $.evolve({ history: null }) :
      $.evolve({ busy: true, error: "" }).run(TodoRequest.make({ id: $.props.id })),
    Loaded: ($, { history }) => $.evolve({ busy: false, history }),
    Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
  },
  view: (h, model) => AsyncResult.match(h.queries.lists, {
    onInitial: () => h.p.attr("role", "status").children("Loading list…"),
    onFailure: () => h.p.attr("role", "alert").children("Couldn't load this list."),
    onSuccess: ({ value }) => {
      const live = value.find(list => list.id === h.props.id);
      if (!live) return h.p.class("text-sm text-muted-foreground").children("List unavailable.");
      const list = model.saved && model.saved.id === live.id && model.saved.revision > live.revision ? model.saved : live;
      const { revision, items, pinned, title } = list;
      const { draft, busy, history } = model;
      const locked = busy || !!draft;
      const done = items.filter(item => item.status === "done").length;
      const start = (action: typeof Draft.Type["action"], text = "", itemId = "", assignee = "") =>
        Message.Start({ draft: { action, text, itemId, assignee, revision } });
      const editor = () => {
        if (!draft) return null;
        const { action, itemId } = draft;
        const text = draft.text.trim();
        const stale = draft.revision !== revision;
        const patch: TodoPatch = action === "rename" ? { action, text, revision: draft.revision } :
          { action, text, revision: draft.revision, assignee: draft.assignee.trim().replace(/^@/, ""), ...(action === "edit" ? { itemId } : {}) };
        const label = action === "rename" ? "List title" : "Task";
        return h.form.class("space-y-2 border-t border-border pt-3").on("submit", Message.Save({ patch })).children(
          action === "rename"
            ? h.input.class(field).attrs({ "aria-label": label, placeholder: label, maxlength: "200" })
              .value(draft.text).disabled(busy).on("input", ({ value }) => Message.Change({ field: "text", value }))
            : h.textarea.class(field).attrs({ "aria-label": label, placeholder: label, rows: "2", maxlength: "2000" })
              .value(draft.text).disabled(busy).on("input", ({ value }) => Message.Change({ field: "text", value })),
          action !== "rename" && h.div.class("space-y-1").children(
            h.input.class(field).attrs({ "aria-label": "Assignee label", placeholder: "@handle (optional)", pattern: "@?[a-z][a-z0-9_\\-]{0,31}", title: "Use a lowercase agent handle" })
              .value(draft.assignee).disabled(busy).on("input", ({ value }) => Message.Change({ field: "assignee", value })),
            h.p.class("text-xs text-muted-foreground").children("Assigning saves the name. Use Send to start the task.")),
          stale && h.p.attr("role", "alert").children("List updated. Cancel and reopen the editor to use the latest version."),
          h.div.class("flex flex-wrap items-center justify-end gap-1").children(
            action === "edit" && h.button.class("mr-auto min-h-10 px-2 text-red-400").attr("type", "button").disabled(busy || stale)
              .on("click", Message.Save({ patch: { revision: draft.revision, action: "remove", itemId } })).children("Remove"),
            h.button.class("min-h-10 px-2").attr("type", "button").disabled(busy).on("click", Message.Cancel()).children("Cancel"),
            h.button.class(button).attr("type", "submit").disabled(busy || !text || stale).children(action === "add" ? "Add" : "Save")));
      };
      return h.section.class("pointer-events-auto relative z-10 mt-2 rounded-2xl border border-border bg-black/40 px-3 py-2 text-sm")
        .attrs({ "data-todo-id": list.id, "aria-label": title }).children(
          h.div.class("flex flex-wrap items-center gap-1").children(
            h.div.class("min-w-0 flex-1 wrap-anywhere").children(
              h.h3.class("text-base font-bold").children(title),
              h.span.class("text-xs text-muted-foreground").children("@" + list.owner)),
            h.button.class(button).attr("type", "button").disabled(locked).on("click", start("rename", title)).children("Rename"),
            h.button.class(button).attrs({ type: "button", "aria-pressed": pinned ? "true" : "false" }).disabled(locked)
              .on("click", Message.Save({ patch: { revision, action: "pin", pinned: !pinned } })).children(pinned ? "Unpin" : "Pin")),
          draft?.action === "rename" && editor(),
          h.div.class("flex items-center gap-3 pb-2 text-xs text-muted-foreground").children(
            h.span.attr("aria-live", "polite").children(`${done} of ${items.length} done`),
            h.div.class("h-1.5 flex-1 overflow-hidden rounded-full bg-hover").children(
              h.div.class("h-full bg-accent").style({ width: `${100 * done / (items.length || 1)}%` }))),
          items.map(item => {
            const checked = item.status === "done";
            const change = (status: typeof item.status) => Message.Save({ patch: { revision, action: "edit", itemId: item.id, status } });
            return h.div.key(item.id).class("border-t border-border py-1").children(
              h.div.class("flex flex-wrap items-center gap-x-1").children(
                h.label.class("flex min-h-11 min-w-[45%] flex-1 items-center gap-2").children(
                  h.input.class("size-5 shrink-0 accent-accent").attr("type", "checkbox").checked(checked).disabled(locked)
                    .on("change", change(checked ? "open" : "done")),
                  h.span.class("min-w-0 wrap-anywhere").children(
                    h.span.class(checked && "text-muted-foreground line-through").children(item.text),
                    item.assignee && h.span.class("block text-xs text-muted-foreground").children("@" + item.assignee))),
                h.select.class("ml-auto min-h-10 rounded-lg bg-hover px-1").attr("aria-label", "Status for " + item.text)
                  .prop("value", item.status).disabled(locked)
                  .on("change", ({ value }) => change(value === "doing" || value === "done" ? value : "open"))
                  .children(Object.entries(statuses).map(([value, label]) => h.option.key(value).attr("value", value).children(label))),
                h.button.class(button).attrs({ type: "button", "aria-label": "Edit " + item.text }).disabled(locked)
                  .on("click", start("edit", item.text, item.id, item.assignee)).children("Edit")),
              item.assignee && item.status === "open" && h.button.class(button).attr("type", "button")
                .disabled(locked).on("click", Message.Send({ task: { revision, itemId: item.id } })).children("Send to @" + item.assignee),
              draft?.action === "edit" && draft.itemId === item.id && editor());
          }),
          (draft?.action === "add" || (draft?.action === "edit" && !items.some(item => item.id === draft.itemId))) && editor(),
          h.div.class("flex flex-wrap justify-between border-t border-border").children(
            h.button.class(button).attr("type", "button").disabled(locked).on("click", start("add")).children("+ Add task"),
            h.button.class(button).attrs({ type: "button", "aria-expanded": history ? "true" : "false" }).disabled(locked)
              .on("click", Message.ToggleHistory()).children(history ? "Hide history" : `History · v${revision}`)),
          model.error && h.p.class("py-2 text-red-400").attr("role", "alert").children(model.error),
          history && h.div.class("max-h-80 overflow-y-auto border-t border-border").children(
            !history.length && h.p.children("No revisions yet."),
            history.map(version => h.details.key(String(version.revision)).class("py-2 wrap-anywhere").children(
              h.summary.class("cursor-pointer py-1 font-semibold").children(`v${version.revision} · ${version.title}${version.pinned ? " · Pinned" : ""}`),
              h.p.class("text-xs text-muted-foreground").children(new Date(version.updatedAt).toLocaleString()),
              version.items.map(item => h.p.key(item.id).class("mt-1").children(
                statuses[item.status], " · ", item.text, item.assignee && " · " + item.assignee))))),
        );
    },
  }),
}).pipe(Component.provide(TodoRequest.layer));
