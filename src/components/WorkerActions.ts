import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { GetFeed } from "../queries/GetFeed.ts";
import { FeedApi } from "../services/FeedApi.ts";
import { StopWorker } from "./StopWorker.ts";

const Message = UiSchema.TaggedEnum({
  Open: {}, Cancel: {}, Change: { note: Schema.String }, Submit: { rootId: Schema.String },
  Queued: {}, Failed: { reason: Schema.String },
});

class Steer extends Command.Service<Steer>()("feed/SteerWorker", {
  args: { id: Schema.String, rootId: Schema.String, owner: Schema.String, note: Schema.String },
  success: Message, mode: "queue",
}) {
  static readonly layer = this.toLayer(Effect.gen(function* () {
    const api = yield* FeedApi;
    return ({ id, rootId, owner, note }) => api.steerWorker(id, rootId, owner, note).pipe(Effect.match({
      onSuccess: () => Message.Queued(),
      onFailure: e => Message.Failed({ reason: e.reason }),
    }));
  }));
}

export const WorkerActions = Html.component({
  name: "WorkerActions",
  props: Schema.Struct({ id: Schema.String, owner: Schema.String, lane: Schema.String }),
  queries: { feed: { query: GetFeed, args: () => ({}) } },
  model: Schema.Struct({ open: Schema.Boolean, busy: Schema.Boolean, queued: Schema.Boolean, note: Schema.String, error: Schema.String }),
  message: Message,
}).make({
  init: () => ({ open: false, busy: false, queued: false, note: "", error: "" }),
  update: {
    Open: $ => $.evolve({ open: true, queued: false }),
    Cancel: $ => $.evolve({ open: false, note: "", error: "" }),
    Change: ($, { note }) => $.evolve({ note }),
    Submit: ($, { rootId }) => {
      const { id, owner } = $.props;
      const note = $.model.note.trim();
      if ($.model.busy || !note) return $.model;
      return $.evolve({ busy: true, error: "" }).run(Steer.make({ id, owner, rootId, note }));
    },
    Queued: $ => $.evolve({ busy: false, open: false, queued: true, note: "" }),
    Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
  },
  view: (h, model) => {
    const { id, owner, lane } = h.props;
    const row = AsyncResult.isSuccess(h.queries.feed) && h.queries.feed.value.find(r =>
      r.activity.workers.some(w => w.id === id && w.owner === owner && w.status === "running"));
    return h.div.class("mt-2 text-sm").children(
      row && model.open ? h.form.class("space-y-2").on("submit", Message.Submit({ rootId: row.post.rootId })).children(
        h.textarea.class("block w-full rounded-lg bg-hover p-2").value(model.note).disabled(model.busy)
          .attrs({ placeholder: "What should this worker do next?", "aria-label": `Direction for ${lane} worker ${id}`, maxlength: "4000" })
          .on("input", ({ value }) => Message.Change({ note: value })),
        h.p.class("text-xs text-muted-foreground").children("This worker will follow up after its current turn."),
        model.error && h.p.attr("role", "alert").children(model.error),
        h.div.class("flex justify-end gap-4").children(
          h.button.attr("type", "button").disabled(model.busy).on("click", Message.Cancel()).children("Cancel"),
          h.button.class("font-semibold text-accent disabled:opacity-50").attr("type", "submit")
            .disabled(model.busy || !model.note.trim()).children(model.busy ? "Queuing…" : "Queue direction")))
      : row && h.div.class("flex flex-wrap items-start").children(
          h.button.class("font-semibold text-accent").attrs({ type: "button", "aria-label": `Steer ${lane} worker ${id}` })
            .on("click", Message.Open()).children("Steer"),
          StopWorker(h, { key: id, props: { id, owner, lane, rootId: row.post.rootId } }),
          model.queued && h.span.attr("role", "status").children("Direction queued for the next turn.")));
  },
}).pipe(Component.provide(Steer.layer), Component.provide(GetFeed.layer));
