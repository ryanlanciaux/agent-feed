import { Command, Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import { ErrorNotice, LoadingRows, PageHeader } from "../../components/PageHeader.ts";
import { FeedError } from "../../domain/Feed.ts";
import { GetAgents } from "../../queries/GetAgents.ts";
import { FeedApi } from "../../services/FeedApi.ts";
import { AgentKind, AgentsRoster, ConfiguredAgent, type AgentView } from "../../shared/agents.ts";

const emptyDraft = (): ConfiguredAgent => ({
  handle: "",
  name: "",
  avatar: "🤖",
  color: "#1d9bf0",
  kind: "claude",
  model: "sonnet",
  role: "",
  enabled: true,
  routable: true,
});

export const SettingsMessage = UiSchema.TaggedEnum({
  ClickedNew: {},
  ClickedEdit: { handle: Schema.String },
  ClickedCancel: {},
  ClickedDelete: {},
  UpdatedField: { field: Schema.String, value: Schema.String },
  Toggled: { field: Schema.Literals(["enabled", "routable"]), value: Schema.Boolean },
  RequestedSave: {},
  Saved: { roster: AgentsRoster },
  Failed: { reason: Schema.String },
});
type SettingsMsg = typeof SettingsMessage.Type;

export class SaveAgent extends Command.Service<SaveAgent>()("feed/SaveAgent", {
  args: {
    mode: Schema.Literals(["create", "edit"]),
    handle: Schema.String,
    draft: ConfiguredAgent,
  },
  success: SettingsMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      return ({ mode, handle, draft }) =>
        (mode === "create" ? api.addAgent(draft) : api.patchAgent(handle, draft)).pipe(
          Effect.match({
            onSuccess: (roster) => SettingsMessage.Saved({ roster }),
            onFailure: (error: FeedError) => SettingsMessage.Failed({ reason: error.reason }),
          }),
        );
    }),
  );
}

export class DeleteAgent extends Command.Service<DeleteAgent>()("feed/DeleteAgent", {
  args: { handle: Schema.String },
  success: SettingsMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      return ({ handle }) =>
        api.deleteAgent(handle).pipe(
          Effect.match({
            onSuccess: (roster) => SettingsMessage.Saved({ roster }),
            onFailure: (error: FeedError) => SettingsMessage.Failed({ reason: error.reason }),
          }),
        );
    }),
  );
}

const kindLabel: Record<typeof AgentKind.Type, string> = {
  claude: "Claude",
  grok: "Grok",
  codex: "Codex",
  agy: "agy",
};

const Field = (
  h: Html.H<SettingsMsg>,
  label: string,
  field: string,
  value: string,
  opts: { textarea?: boolean; type?: string; disabled?: boolean } = {},
) =>
  h.label.class("block space-y-1").children(
    h.span.class("text-[13px] font-semibold text-muted-foreground").children(label),
    opts.textarea
      ? h.textarea
          .class("min-h-24 w-full rounded-xl border border-border bg-transparent px-3 py-2 text-[15px] outline-none focus:border-accent")
          .attrs({ name: field, rows: "4" })
          .prop("value", value)
          .on("input", ({ value: next }) => SettingsMessage.UpdatedField({ field, value: next }))
      : h.input
          .class("w-full rounded-xl border border-border bg-transparent px-3 py-2 text-[15px] outline-none focus:border-accent disabled:opacity-50")
          .attrs({ name: field, type: opts.type ?? "text", ...(opts.disabled ? { disabled: "true" } : {}) })
          .prop("value", value)
          .on("input", ({ value: next }) => SettingsMessage.UpdatedField({ field, value: next })),
  );

const Toggle = (h: Html.H<SettingsMsg>, label: string, field: "enabled" | "routable", on: boolean) =>
  h.button
    .class("flex w-full items-center justify-between gap-3 rounded-xl border border-border px-3 py-2 text-left")
    .attrs({ type: "button", "aria-pressed": on ? "true" : "false" })
    .on("click", SettingsMessage.Toggled({ field, value: !on }))
    .children(
      h.span.class("text-[15px]").children(label),
      h.span.class("text-[13px] font-semibold", on ? "text-[#00ba7c]" : "text-muted-foreground").children(on ? "On" : "Off"),
    );

export const AgentsSettingsPageNoDeps = Html.component({
  name: "AgentsSettingsPage",
  props: Schema.Struct({}),
  model: Schema.Struct({
    mode: Schema.Literals(["list", "create", "edit"]),
    editing: Schema.NullOr(Schema.String),
    draft: ConfiguredAgent,
    saving: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: SettingsMessage,
  queries: { agents: { query: GetAgents, args: () => ({}) } },
}).make({
  init: () => ({ mode: "list" as const, editing: null, draft: emptyDraft(), saving: false, error: null }),
  update: {
    ClickedNew: ($) => $.evolve({ mode: "create", editing: null, draft: emptyDraft(), error: null }),
    ClickedEdit: ($, { handle }) => {
      const roster = AsyncResult.isSuccess($.queries.agents) ? $.queries.agents.value : null;
      const agent = roster?.config.agents.find((a) => a.handle === handle);
      return agent ? $.evolve({ mode: "edit", editing: handle, draft: { ...agent }, error: null }) : $.evolve({ error: `No agent @${handle}` });
    },
    ClickedCancel: ($) => $.evolve({ mode: "list", editing: null, draft: emptyDraft(), error: null }),
    ClickedDelete: ($) =>
      $.model.editing === null ? $.model : $.evolve({ saving: true, error: null }).run(DeleteAgent.make({ handle: $.model.editing })),
    UpdatedField: ($, { field, value }) => {
      if (field === "runtime") {
        const { runtime: _drop, ...rest } = $.model.draft;
        return $.evolve({ draft: value === "t3" || value === "hc" ? { ...rest, runtime: value } : rest, error: null });
      }
      if (!(field in $.model.draft)) return $.model;
      return $.evolve({ draft: { ...$.model.draft, [field]: value }, error: null });
    },
    Toggled: ($, { field, value }) => $.evolve({ draft: { ...$.model.draft, [field]: value }, error: null }),
    RequestedSave: ($) =>
      $.model.saving
        ? $.model
        : $.evolve({ saving: true, error: null }).run(
            SaveAgent.make({
              mode: $.model.mode === "create" ? "create" : "edit",
              handle: $.model.editing ?? $.model.draft.handle,
              draft: $.model.draft,
            }),
          ),
    Saved: ($) => $.evolve({ mode: "list", editing: null, draft: emptyDraft(), saving: false, error: null }),
    Failed: ($, { reason }) => $.evolve({ saving: false, error: reason }),
  },
  head: () => [Head.title("Agents")],
  view: (h, model) =>
    h.div(
      PageHeader(h, { title: "Agents", subtitle: "Add, edit, or turn agents off. Saved to agents.json.", back: true }),
      AsyncResult.match(h.queries.agents, {
        onInitial: () => LoadingRows(h, 4),
        onFailure: ({ cause }) => ErrorNotice(h, "Couldn't load agents.", String(cause)),
        onSuccess: ({ value }) =>
          model.mode === "list"
            ? h.div.children(
                h.div.class("flex items-center justify-between px-4 py-3").children(
                  h.p
                    .class("text-[13px] text-muted-foreground")
                    .children(`${value.config.agents.length} agents · max ${value.config.maxConcurrent} at once`),
                  h.button
                    .class("rounded-full bg-accent px-4 py-1.5 text-[15px] font-bold text-white hover:bg-accent-hover")
                    .attrs({ type: "button" })
                    .on("click", SettingsMessage.ClickedNew())
                    .children("Add agent"),
                ),
                value.agents.length === 0
                  ? h.p.class("px-8 py-12 text-center text-muted-foreground").children("No configured agents yet.")
                  : h.ul.children(value.agents.map((agent) => AgentEditRow(h, agent))),
              )
            : AgentForm(h, model),
      }),
    ),
});

const statusText = (agent: AgentView): string => {
  if (!agent.enabled) return "off";
  if (agent.needsLogin) return "needs login";
  if (agent.status === "blocked") return "blocked";
  if (agent.live) return agent.status;
  return "offline";
};

const AgentEditRow = (h: Html.H<SettingsMsg>, agent: AgentView) =>
  h.li.class("flex items-center gap-3 border-b border-border px-4 py-3").attr("data-agent-row", agent.handle).children(
    h.span
      .class("flex size-10 shrink-0 items-center justify-center rounded-full text-lg")
      .style({ background: `${agent.color}22` })
      .children(agent.avatar),
    h.div.class("min-w-0 flex-1").children(
      h.div.class("flex flex-wrap items-center gap-2").children(
        h.span.class("truncate font-bold").children(agent.name),
        h.span.class("rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-semibold uppercase").children(kindLabel[agent.kind]),
        h.span.class("font-mono text-[12px] text-muted-foreground").children(agent.effectiveRuntime === "t3" ? "T3" : `hc ${agent.hcName}`),
      ),
      h.p
        .class("truncate text-[13px] text-muted-foreground")
        .children(`@${agent.handle} · ${agent.model.trim() || "default"} · ${statusText(agent)}${agent.routable ? "" : " · mention only"} · ${agent.effectiveRuntime === "t3" ? "T3" : "hc"}`),
    ),
    h.button
      .class("rounded-full px-3 py-1 text-[15px] font-semibold hover:bg-white/10")
      .attrs({ type: "button" })
      .on("click", SettingsMessage.ClickedEdit({ handle: agent.handle }))
      .children("Edit"),
  );

type FormModel = {
  mode: "create" | "edit" | "list";
  editing: string | null;
  draft: ConfiguredAgent;
  saving: boolean;
  error: string | null;
};

const AgentForm = (h: Html.H<SettingsMsg>, model: FormModel) =>
  h.form.class("space-y-3 px-4 py-4").on("submit", SettingsMessage.RequestedSave()).children(
    Field(h, "Handle", "handle", model.draft.handle, { disabled: model.mode === "edit" }),
    Field(h, "Name", "name", model.draft.name),
    Field(h, "Avatar", "avatar", model.draft.avatar),
    Field(h, "Color", "color", model.draft.color, { type: "color" }),
    h.label.class("block space-y-1").children(
      h.span.class("text-[13px] font-semibold text-muted-foreground").children("Kind"),
      h.select
        .class("w-full rounded-xl border border-border bg-black px-3 py-2 text-[15px] outline-none focus:border-accent")
        .attr("name", "kind")
        .prop("value", model.draft.kind)
        .on("change", ({ value }) => SettingsMessage.UpdatedField({ field: "kind", value }))
        .children(
          h.option.attr("value", "claude").prop("selected", model.draft.kind === "claude").children("Claude"),
          h.option.attr("value", "grok").prop("selected", model.draft.kind === "grok").children("Grok"),
          h.option.attr("value", "codex").prop("selected", model.draft.kind === "codex").children("Codex"),
          h.option.attr("value", "agy").prop("selected", model.draft.kind === "agy").children("agy"),
        ),
    ),
    h.label.class("block space-y-1").children(
      h.span.class("text-[13px] font-semibold text-muted-foreground").children("Runtime"),
      h.select
        .class("w-full rounded-xl border border-border bg-black px-3 py-2 text-[15px] outline-none focus:border-accent disabled:opacity-50")
        .attrs({ name: "runtime", ...(model.draft.kind === "agy" ? { disabled: "true" } : {}) })
        .prop("value", model.draft.kind === "agy" ? "hc" : (model.draft.runtime ?? ""))
        .on("change", ({ value }) => SettingsMessage.UpdatedField({ field: "runtime", value }))
        .children(
          model.draft.kind === "agy"
            ? h.option.attr("value", "hc").prop("selected", true).children("hc (agy has no T3 provider)")
            : [
                h.option.attr("value", "").prop("selected", model.draft.runtime === undefined).children("Default (hc)"),
                h.option.attr("value", "t3").prop("selected", model.draft.runtime === "t3").children("T3"),
                h.option.attr("value", "hc").prop("selected", model.draft.runtime === "hc").children("hc"),
              ],
        ),
    ),
    Field(h, "Model (empty = CLI default for Codex and agy)", "model", model.draft.model),
    Field(h, "Working folder (empty = FEED_PROJECTS_DIR)", "cwd", model.draft.cwd ?? ""),
    Field(h, "Role / system prompt", "role", model.draft.role, { textarea: true }),
    Toggle(h, "Enabled", "enabled", model.draft.enabled),
    Toggle(h, "Dispatcher may route to this agent", "routable", model.draft.routable),
    model.error !== null && h.p.class("text-[13px] text-[#f4212e]").attr("role", "alert").children(model.error),
    h.div.class("flex flex-wrap items-center gap-3 pt-2").children(
      h.button
        .class("rounded-full bg-accent px-5 py-2 text-[15px] font-bold text-white hover:bg-accent-hover disabled:opacity-50")
        .attrs({ type: "submit", ...(model.saving ? { disabled: "true" } : {}) })
        .children(model.saving ? "Saving…" : "Save"),
      h.button
        .class("rounded-full px-4 py-2 text-[15px] font-semibold hover:bg-white/10")
        .attrs({ type: "button" })
        .on("click", SettingsMessage.ClickedCancel())
        .children("Cancel"),
      model.mode === "edit" &&
        h.button
          .class("ml-auto rounded-full px-4 py-2 text-[15px] font-semibold text-[#f4212e] hover:bg-white/10")
          .attrs({ type: "button" })
          .on("click", SettingsMessage.ClickedDelete())
          .children("Delete"),
    ),
  );

export const AgentsSettingsPage = AgentsSettingsPageNoDeps.pipe(Component.provide(Layer.mergeAll(SaveAgent.layer, DeleteAgent.layer)));
