import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Schema } from "effect";
import { FeedApi } from "../services/FeedApi.ts";

const Message = UiSchema.TaggedEnum({
  Confirm: {}, Cancel: {}, Stop: {}, Finished: {}, Failed: { reason: Schema.String },
});
const target = { id: Schema.String, owner: Schema.String, rootId: Schema.String };
class Stop extends Command.Service<Stop>()("feed/StopWorker", {
  args: target, success: Message, mode: "queue",
}) {
  static readonly layer = this.toLayer(Effect.gen(function* () {
    const api = yield* FeedApi;
    return ({ id, rootId, owner }) => api.stopWorker(id, rootId, owner).pipe(Effect.match({
      onSuccess: () => Message.Finished(),
      onFailure: e => Message.Failed({ reason: e.reason }),
    }));
  }));
}

export const StopWorker = Html.component({
  name: "StopWorker",
  props: Schema.Struct({ ...target, lane: Schema.String }),
  model: Schema.Struct({ confirming: Schema.Boolean, busy: Schema.Boolean, error: Schema.String }),
  message: Message,
}).make({
  init: () => ({ confirming: false, busy: false, error: "" }),
  update: {
    Confirm: $ => $.evolve({ confirming: true, error: "" }),
    Cancel: $ => $.evolve({ confirming: false }),
    Stop: $ => $.evolve({ busy: true }).run(Stop.make($.props)),
    Finished: $ => $.evolve({ busy: false, confirming: false }),
    Failed: ($, { reason }) => $.evolve({ busy: false, confirming: false, error: reason }),
  },
  view: (h, model) => h.div.class("flex flex-wrap items-center gap-3 px-4 pb-3 text-sm").children(
    model.confirming && h.span.children("The owner and other workers will continue."),
    h.button.class("font-semibold text-red-400").attr("type", "button").disabled(model.busy)
      .on("click", model.confirming ? Message.Stop() : Message.Confirm())
      .children(`${model.confirming ? "Confirm stop" : "Stop"} ${h.props.lane} worker · ${h.props.id}`),
    model.confirming && h.button.attr("type", "button").disabled(model.busy).on("click", Message.Cancel()).children("Cancel"),
    model.error && h.span.attr("role", "alert").children(model.error)),
}).pipe(Component.provide(Stop.layer));
