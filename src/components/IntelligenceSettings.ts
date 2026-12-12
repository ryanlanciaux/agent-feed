import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Schema } from "effect";
import {
  capabilities, defaultWeights, IntelligenceStatus, Preferences, weights, type Capability,
} from "../shared/intelligence.ts";

const labels = {
  embeddings: "Search embeddings", synthesis: "Ask answers",
  extraction: "Fact extraction", summaries: "Summaries",
  semantic: "Semantic", keyword: "Keyword", relationships: "Relationships",
  recency: "Recency", projectRelevance: "Project relevance",
};
const Action = Schema.Literals(["refresh", "save", ...capabilities]);
const samePreferences = Schema.toEquivalence(Preferences);
const Message = UiSchema.TaggedEnum({
  Toggle: {},
  Edit: { preferences: Preferences },
  Request: { action: Action },
  Received: { status: IntelligenceStatus },
  Failed: { reason: Schema.String },
  Cancelled: {},
});

class RequestSettings extends Command.Service<RequestSettings>()("feed/RequestSettings", {
  args: { action: Action, preferences: Schema.NullOr(Preferences), confirmation: Schema.String },
  success: Message, mode: "queue",
}) {
  static readonly layer = this.toLayer(Effect.gen(function* () {
    return ({ action, preferences, confirmation }) => Effect.tryPromise({
      try: async signal => {
        if (confirmation && !window.confirm(confirmation)) return Message.Cancelled();
        const test = action !== "refresh" && action !== "save";
        const response = await fetch(test ? "/api/intelligence/test" : "/api/intelligence", {
          signal,
          ...(action === "refresh" ? {} : {
            method: test ? "POST" : "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(test ? { capability: action, preferences } : preferences),
          }),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data?.error || `Request failed (${response.status}).`);
        if (!Schema.is(IntelligenceStatus)(data)) throw new Error("Unexpected intelligence status.");
        return Message.Received({ status: data });
      },
      catch: error => error instanceof Error ? error.message : "Could not reach the server.",
    }).pipe(Effect.catch(reason => Effect.succeed(Message.Failed({ reason }))));
  }));
}

const button = "rounded-full border border-border px-3 py-1 text-xs font-semibold hover:bg-white/10 disabled:opacity-50";
const field = "min-w-0 rounded-lg border border-border bg-black px-2 py-2 text-sm outline-none focus:border-accent";
const muted = "text-xs text-muted-foreground";
const refresh = { pending: "refresh", error: "", notice: "" } as const;
const load = () => RequestSettings.make({ action: "refresh", preferences: null, confirmation: "" });

export const IntelligenceSettings = Html.component({
  name: "IntelligenceSettings",
  props: Schema.Struct({}),
  model: Schema.Struct({
    open: Schema.Boolean, status: Schema.NullOr(IntelligenceStatus), draft: Schema.NullOr(Preferences),
    pending: Schema.NullOr(Action), error: Schema.String, notice: Schema.String,
  }),
  message: Message,
}).make({
  init: () => ({ open: false, status: null, draft: null, pending: null, error: "", notice: "" }),
  update: {
    Toggle: $ => $.model.open || $.model.pending
      ? $.evolve({ open: !$.model.open })
      : $.evolve({ open: true, ...refresh }).run(load()),
    Edit: ($, { preferences }) => $.evolve({
      draft: $.model.status && samePreferences(preferences, $.model.status.preferences) ? null : preferences,
      error: "", notice: "",
    }),
    Request: ($, { action }) => {
      const { pending, status, draft } = $.model;
      if (pending) return $.model;
      if (action === "refresh") return $.evolve(refresh).run(load());
      if (!status) return $.model;
      const preferences = draft ?? status.preferences;
      const remote = capabilities.filter(cap => (action === "save" || action === cap) &&
        status.providers.some(p => p.name === preferences.intelligence[cap].provider && p.remote));
      const targets = remote.map(cap => `${labels[cap]} → ${preferences.intelligence[cap].provider}`).join("\n");
      const confirmation = !targets ? "" : action === "save"
        ? `These providers may receive private feed content, including past posts and queries. Save these settings?\n\n${targets}`
        : `Send a test request to this remote provider?\n\n${targets}`;
      return $.evolve({ pending: action, error: "", notice: "" })
        .run(RequestSettings.make({ action, preferences, confirmation }));
    },
    Received: ($, { status }) => {
      const action = $.model.pending;
      const fallback = action === "save" ? "Settings saved." : action && action !== "refresh" ? `${labels[action]} tested.` : "";
      const tested = action && action !== "save" && action !== "refresh";
      const saved = tested && $.model.status ? $.model.status.preferences : status.preferences;
      const draft = $.model.draft;
      return $.evolve({ status: { ...status, preferences: saved },
        draft: action === "save" || !draft || samePreferences(draft, saved) ? null : draft,
        pending: null, notice: status.notice || fallback });
    },
    Failed: ($, { reason }) => $.evolve({ pending: null, error: reason }),
    Cancelled: $ => $.evolve({ pending: null }),
  },
  view: (h, { open, status, draft, pending, error, notice }) => {
    const prefs = draft ?? status?.preferences;
    const busy = pending !== null;
    const invalidWeights = prefs && !prefs.retrieval.semantic && !prefs.retrieval.keyword;
    const missingModel = prefs && capabilities.some(cap => {
      const choice = prefs.intelligence[cap];
      return choice.provider !== "off" && !choice.model.trim();
    });
    const blocked = busy || !!invalidWeights || !!missingModel;
    return h.section.class("border-b border-border px-4 py-3 text-sm").children(
      h.button.class("flex w-full items-center justify-between gap-2 hover:text-accent")
        .attrs({ type: "button", "aria-expanded": open ? "true" : "false" }).on("click", Message.Toggle()).children(
          h.span.class("font-bold").children("Models & providers"),
          h.span.class(muted).children(draft ? "Unsaved changes" : "", open ? "  ▴" : "  ▾")),
      open && h.div.class("mt-3 space-y-3").children(
        h.div.class("flex items-center justify-between gap-2").children(
          h.div.class(muted).children(status
            ? `${status.index.indexed} indexed · ${status.index.pending} pending · ${status.index.dimensions} dimensions · ${status.background.pending} background tasks pending`
            : pending ? "Loading settings…" : "Settings unavailable"),
          h.button.class(button).attr("type", "button").disabled(busy)
            .on("click", Message.Request({ action: "refresh" })).children(pending === "refresh" ? "Refreshing…" : "Refresh")),
        status?.index.error && h.p.class("text-xs text-red-400").children("Index · ", status.index.error),
        status?.background.error && h.p.class("text-xs text-red-400").children("Background tasks · ", status.background.error),
        status && prefs && h.div.class("rounded-xl border border-border px-3").children(
          capabilities.map((cap, i) => {
            const choice = prefs.intelligence[cap];
            const providers = status.providers.filter(p => p.capabilities.includes(cap));
            const provider = providers.find(p => p.name === choice.provider);
            const edit = (name: string, model: string) => Message.Edit({ preferences: {
              ...prefs, intelligence: { ...prefs.intelligence, [cap]: { provider: name, model } },
            } });
            return h.div.key(cap).class(i ? "border-t border-border py-3" : "py-3").children(
              h.div.class("mb-2 flex items-center justify-between gap-2").children(
                h.span.class("font-semibold").children(labels[cap]),
                provider && h.button.class(button).attrs({ type: "button", "aria-label": `Test ${labels[cap]}` })
                  .disabled(blocked || !provider.authenticated).on("click", Message.Request({ action: cap }))
                  .children(pending === cap ? "Testing…" : "Test")),
              h.div.class("flex flex-wrap gap-2").children(
                h.select.class(field + " max-w-full").attr("aria-label", `${labels[cap]} provider`)
                  .prop("value", choice.provider).disabled(busy).on("change", ({ value }) => {
                    const saved = status.preferences.intelligence[cap];
                    const type = providers.find(p => p.name === value)?.type;
                    return edit(value, saved.provider === value ? saved.model :
                      type === "transformers" ? "Xenova/all-MiniLM-L6-v2" :
                      type === "ollama" && cap !== "embeddings" ? "auto" : "");
                  }).children(
                    h.option.attr("value", "off").children("Off"),
                    providers.map(p => h.option.key(p.name).attr("value", p.name)
                      .children(p.name, p.remote ? " · Remote" : " · Local"))),
                provider && h.input.class(field + " flex-1 basis-48").attrs({
                  type: "text", "aria-label": `${labels[cap]} model`, maxlength: "160",
                  placeholder: provider.type === "transformers" ? "owner/model" :
                    provider.type === "ollama" && cap !== "embeddings" ? "auto or model name" : "Model name",
                }).value(choice.model).disabled(busy).on("input", ({ value }) => edit(choice.provider, value))),
              (cap === "extraction" || cap === "summaries") && provider &&
                h.p.class("mt-2 " + muted).children("Indexes past and future completed threads for search."),
              provider?.remote && h.p.class("mt-2 text-xs text-amber-400").children("Remote provider may receive private feed content."),
              provider && !provider.authenticated && h.p.class("mt-2 text-xs text-red-400").children("Missing provider credential on the server."));
          })),
        prefs && h.div.class("space-y-2 rounded-xl border border-border p-3").children(
          h.div.class("flex items-center justify-between gap-2").children(
            h.span.class("font-bold").children("Retrieval weights"),
            h.button.class(button).attr("type", "button").disabled(busy)
              .on("click", Message.Edit({ preferences: { ...prefs, retrieval: defaultWeights } })).children("Reset weights")),
          weights.map(key => h.label.key(key).class("flex items-center gap-3 text-xs").children(
            h.span.class("w-24").children(labels[key]),
            h.input.class("min-w-0 flex-1 accent-accent").attrs({ type: "range", min: "0", max: "100" })
              .disabled(busy).value(String(prefs.retrieval[key])).on("input", ({ value }) => Message.Edit({
                preferences: { ...prefs, retrieval: { ...prefs.retrieval, [key]: Number(value) } },
              })),
            h.span.class("w-8 text-right font-mono").children(String(prefs.retrieval[key]))))),
        invalidWeights && h.p.class("text-xs text-red-400").children("Set semantic or keyword weight above zero."),
        missingModel && h.p.class(muted).children("Enter a model name for each enabled provider."),
        error && h.p.class("text-sm text-red-400 wrap-anywhere").attr("role", "alert").children(error),
        notice && h.p.class("text-sm text-accent").attr("role", "status").children(notice),
        prefs && h.div.class("flex flex-wrap justify-start gap-2").children(
          draft && status && h.button.class(button).attr("type", "button").disabled(busy)
            .on("click", Message.Edit({ preferences: status.preferences })).children("Discard changes"),
          h.button.class("rounded-full bg-accent px-4 py-2 text-sm font-bold text-white disabled:opacity-50")
            .attr("type", "button").disabled(blocked || !draft).on("click", Message.Request({ action: "save" }))
            .children(pending === "save" ? "Saving…" : "Save settings"))),
    );
  },
}).pipe(Component.provide(RequestSettings.layer));
