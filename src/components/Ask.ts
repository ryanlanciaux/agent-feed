import { Command, Component, UiSchema } from "@effect/ui";
import { Html, HtmlCommand } from "@effect/ui/html";
import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { GetMemory } from "../queries/GetMemory.ts";
import { postHref } from "../routes.ts";
import { FeedApi } from "../services/FeedApi.ts";
import { Answer } from "../shared/activity.ts";

const Message = UiSchema.TaggedEnum({
  Toggle: {}, Change: { query: Schema.String }, Select: { project: Schema.String },
  Submit: {}, Found: { result: Answer }, Failed: { reason: Schema.String },
});
const Field = Html.ref("AskField", "input");

class Lookup extends Command.Service<Lookup>()("feed/Lookup", {
  args: { query: Schema.String, project: Schema.String, context: Schema.String },
  success: Message, mode: "queue",
}) {
  static readonly layer = this.toLayer(Effect.gen(function* () {
    const api = yield* FeedApi;
    return ({ query, project, context }) => api.ask(query, project, context).pipe(Effect.match({
      onSuccess: result => Message.Found({ result }),
      onFailure: error => Message.Failed({ reason: error.reason }),
    }));
  }));
}

export const Ask = Html.component({
  name: "Ask",
  props: Schema.Struct({ context: Schema.String }),
  model: Schema.Struct({ open: Schema.Boolean, query: Schema.String, project: Schema.String,
    busy: Schema.Boolean, error: Schema.String, result: Schema.NullOr(Answer) }),
  message: Message,
  queries: { memory: { query: GetMemory, args: () => ({}) } },
}).make({
  init: () => ({ open: false, query: "", project: "", busy: false, error: "", result: null }),
  update: {
    Toggle: $ => $.model.open ? $.evolve({ open: false }) :
      $.evolve({ open: true }).run(HtmlCommand.focus(Field, () => undefined).pipe(Command.asNoop)),
    Change: ($, { query }) => $.evolve({ query, result: null, error: "" }),
    Select: ($, { project }) => $.evolve({ project, result: null, error: "" }),
    Submit: $ => $.model.busy || !$.model.query.trim() ? $.model :
      $.evolve({ busy: true, result: null, error: "" }).run(Lookup.make({
        query: $.model.query.trim(), project: $.model.project, context: $.props.context,
      })),
    Found: ($, { result }) => $.evolve({ result, busy: false }),
    Failed: ($, { reason }) => $.evolve({ error: reason, busy: false }),
  },
  view: (h, model) => {
    const projects = AsyncResult.isSuccess(h.queries.memory) ? h.queries.memory.value.catalog : [];
    return h.section.class("border-b border-border px-4 py-2").children(
      h.button.class("flex w-full items-center gap-2 py-1 text-sm text-muted-foreground hover:text-foreground")
        .attrs({ type: "button", "aria-expanded": model.open ? "true" : "false" }).on("click", Message.Toggle())
        .children(h.span.class("font-bold text-accent").children("Ask history"),
          model.open ? "Close" : h.props.context ? "Find related work" : "Where did we leave off?"),
      model.open && h.form.class("mt-2 space-y-3 pb-2").on("submit", Message.Submit()).children(
        h.input.ref(Field).class("w-full rounded-xl border border-border bg-black px-3 py-2 focus:border-accent focus:outline-none")
          .attrs({ type: "search", placeholder: "Where did we fix the nightly build?", "aria-label": "Ask history", maxlength: "1000" })
          .value(model.query).disabled(model.busy).on("input", ({ value }) => Message.Change({ query: value })),
        h.div.class("flex items-center gap-2").children(
          projects.length > 0 && h.select.class("min-w-0 max-w-[52%] rounded-lg bg-hover p-2 text-sm")
            .attr("aria-label", "Project").prop("value", model.project).disabled(model.busy)
            .on("change", ({ value }) => Message.Select({ project: value })).children(
              h.option.attr("value", "").children(h.props.context ? "Use thread context" : "All projects"),
              projects.map(p => h.option.key(p.id).attr("value", p.id).children(p.name))),
          h.button.class("ml-auto rounded-full bg-accent px-4 py-2 text-sm font-bold text-white disabled:opacity-50")
            .attr("type", "submit").disabled(model.busy || !model.query.trim()).children(model.busy ? "Looking…" : "Ask")),
        h.p.class("text-xs text-muted-foreground").children("Searches saved posts using your Memory settings. Nothing gets posted or assigned."),
        model.error && h.p.attr("role", "alert").class("text-red-400").children(model.error),
        model.result && h.div.attr("aria-live", "polite").children(
          h.p.class("mb-2 text-sm text-muted-foreground").children(model.result.scope),
          model.result.summary ? h.div.class("mb-3 rounded-xl border border-accent/30 bg-accent/5 p-3").children(
            h.p.class("mb-1 text-xs font-bold text-accent").children("Local answer"),
            h.p.class("text-[15px] leading-6 whitespace-pre-wrap wrap-anywhere").children(model.result.summary.text),
            h.div.class("mt-2 flex flex-wrap gap-3").children(model.result.summary.sources.map(n =>
              h.a.key(String(n)).class("text-sm font-bold text-accent hover:underline")
                .attr("href", postHref(model.result!.matches[n - 1]!.id)).children(`Source ${n} ↗`))),
          ) : model.result.matches.length > 0 && h.p.class("mb-2 text-sm text-muted-foreground").children("Local answer unavailable. Here are the closest matches."),
          !model.result.matches.length && h.p.class("text-sm").children("No matching threads. Try a project name or a few words from the request."),
          model.result.matches.map((m, index) => h.div.key(m.rootId).class("mb-2 rounded-xl border border-border p-3 text-sm wrap-anywhere").children(
            h.a.class("line-clamp-2 font-bold hover:underline").attr("href", postHref(m.rootId)).children(`${index + 1}. ${m.title}`),
            h.a.class("mt-2 block hover:text-accent").attr("href", postHref(m.id)).children(
              h.span.class("text-xs text-muted-foreground").children(`@${m.handle} · ${new Date(m.date).toLocaleDateString()}${m.final ? " · Final reply" : ""}`),
              m.id !== m.rootId && h.span.class("mt-1 line-clamp-4").children(m.excerpt)),
            h.a.class("mt-2 block text-accent hover:underline").attr("href", postHref(m.rootId)).children("Open thread →"))))),
    );
  },
}).pipe(Component.provide(Lookup.layer));
