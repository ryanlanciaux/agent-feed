import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Schema } from "effect";
import { FeedApi } from "../services/FeedApi.ts";
import { Target } from "../shared/controls.ts";

const Msg = UiSchema.TaggedEnum({
  Select: { action: Schema.String }, Change: { note: Schema.String }, Submit: {},
  Sent: {}, Failed: { reason: Schema.String },
});

class Send extends Command.Service<Send>()("feed/Steer", {
  args: { parentId: Schema.String, body: Schema.String }, success: Msg, mode: "queue",
}) {
  static readonly layer = this.toLayer(Effect.gen(function* () {
    const api = yield* FeedApi;
    return args => api.createPost(args).pipe(Effect.match({
      onSuccess: () => Msg.Sent(), onFailure: e => Msg.Failed({ reason: e.reason }),
    }));
  }));
}

const labels: Record<string, string> = {
  pause: "Pause", resume: "Resume", stop: "Stop", steer: "Steer", hold: "Pause next steps", release: "Resume plan",
};

export const RunControls = Html.component({
  name: "RunControls", props: Target,
  model: Schema.Struct({ action: Schema.String, note: Schema.String, busy: Schema.Boolean, error: Schema.String }),
  message: Msg,
}).make({
  init: () => ({ action: "", note: "", busy: false, error: "" }),
  update: {
    Select: ($, { action }) => $.evolve({ action, error: "" }),
    Change: ($, { note }) => $.evolve({ note }),
    Submit: $ => $.model.busy || !$.model.action || ($.model.action === "steer" && !$.model.note.trim()) ? $.model : $.evolve({ busy: true }).run(Send.make({
      parentId: $.props.parentId,
      body: `/${$.model.action} @${$.props.handle}` + ($.model.action === "steer" ? " " + $.model.note.trim() : ""),
    })),
    Sent: $ => $.evolve({ action: "", busy: false, note: "" }),
    Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
  },
  view: (h, model) => {
    const { handle, kind } = h.props;
    const actions = kind === "plan" ? ["hold"] : kind === "held" ? ["release"] : kind === "paused" ? ["resume"] :
      kind === "message" ? ["steer"] : ["steer", "pause", "stop"];
    const steer = model.action === "steer";
    return h.div.class("mx-4 mb-3 rounded-xl border border-border px-3 py-2 text-sm").children(
      h.div.class("flex flex-wrap items-center gap-3").children(
        h.span.class("mr-auto font-bold").children(kind === "plan" || kind === "held" ? "Plan" : `@${handle}`),
        !model.action && actions.map(action => h.button.key(action).class("py-1 font-semibold", action === "stop" ? "text-red-400" : "text-accent")
          .attr("type", "button").on("click", Msg.Select({ action })).children(labels[action]))),
      model.action && h.form.class("mt-2 space-y-2").on("submit", Msg.Submit()).children(
        steer && h.textarea.class("block w-full rounded-lg bg-hover p-2").value(model.note)
          .attrs({ placeholder: "What should change?", "aria-label": "New direction", maxlength: "4000" })
          .on("input", ({ value }) => Msg.Change({ note: value })),
        h.p.class("text-xs text-muted-foreground").children(steer ?
          kind === "turn" ? "Interrupt and continue with this direction." : "The agent may pick this up on its next turn." :
          model.action === "hold" ? "Active steps will finish. New steps will wait." :
          model.action === "resume" || model.action === "release" ? "Continue from the thread and existing changes." :
          "Interrupt this turn. Existing changes stay in place. Separate workers keep running."),
        h.div.class("flex justify-end gap-4").children(
          h.button.attr("type", "button").disabled(model.busy).on("click", Msg.Select({ action: "" })).children("Cancel"),
          h.button.class("font-semibold text-accent disabled:opacity-50").attr("type", "submit")
            .disabled(model.busy || (steer && !model.note.trim())).children(steer ? "Send direction" : labels[model.action]))),
      model.error && h.p.attr("role", "alert").children(model.error));
  },
}).pipe(Component.provide(Send.layer));
