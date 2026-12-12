import { Command, Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import { ErrorNotice, LoadingRows, PageHeader } from "../../components/PageHeader.ts";
import { PoolSettings, PoolSummary } from "../../components/PoolSettings.ts";
import { FeedError } from "../../domain/Feed.ts";
import { GetAgents } from "../../queries/GetAgents.ts";
import { GetModels } from "../../queries/GetModels.ts";
import { FeedApi } from "../../services/FeedApi.ts";
import { AgentKind, AgentsConfig, AgentsRoster, ConfiguredAgent, DispatcherConfig, effectivePool, PoolConfig, SessionScope, type AgentView, type ModelOption, type ModelsCatalog } from "../../shared/agents.ts";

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

const defaultDispatcherDraft = (config?: AgentsConfig): DispatcherConfig => ({
  ...config?.dispatcher,
  kind: config?.dispatcher?.kind ?? "claude",
  model: config?.dispatcher?.model ?? "opus",
  sessionScope: config?.dispatcher?.sessionScope ?? "agent",
});

export const SettingsMessage = UiSchema.TaggedEnum({
  ClickedNew: {},
  ClickedEdit: { handle: Schema.String },
  ClickedEditDispatcher: {},
  ClickedEditPool: {},
  UpdatedPool: { pool: PoolConfig },
  RequestedSavePool: {},
  ClickedCancel: {},
  ClickedDelete: {},
  UpdatedField: { field: Schema.String, value: Schema.String },
  UpdatedDispatcherField: { field: Schema.String, value: Schema.String },
  Toggled: { field: Schema.Literals(["enabled", "routable"]), value: Schema.Boolean },
  RequestedSave: {},
  RequestedSaveDispatcher: {},
  Saved: { roster: AgentsRoster },
  Failed: { reason: Schema.String },
});
type SettingsMsg = typeof SettingsMessage.Type;

export class SaveSettings extends Command.Service<SaveSettings>()("feed/SaveSettings", {
  args: { config: AgentsConfig },
  success: SettingsMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      return ({ config }) =>
        api.putAgents(config).pipe(
          Effect.match({
            onSuccess: (roster) => SettingsMessage.Saved({ roster }),
            onFailure: (error: FeedError) => SettingsMessage.Failed({ reason: error.reason }),
          }),
        );
    }),
  );
}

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

const fallbackModels: ModelsCatalog = {
  claude: [
    { id: "opus", label: "Claude Opus (default alias)" },
    { id: "sonnet", label: "Claude Sonnet (default alias)" },
    { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
    { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
    { id: "fable", label: "Fable" },
  ],
  grok: [
    { id: "grok-4.6", label: "Grok 4.6" },
    { id: "grok-4.7", label: "Grok 4.7" },
  ],
  codex: [
    { id: "", label: "CLI default" },
    { id: "gpt-5.3-codex", label: "GPT-5.3 Codex" },
    { id: "gpt-5-codex-mini", label: "GPT-5 Codex Mini" },
  ],
  agy: [
    { id: "", label: "CLI default" },
    { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
    { id: "gemini-4-neon-medium", label: "Gemini 4 Neon (Medium)" },
    { id: "gemini-4-neon-low", label: "Gemini 4 Neon (Low)" },
  ],
};

const CUSTOM_SENTINEL = "__custom__";

const ModelPicker = (
  h: Html.H<SettingsMsg>,
  opts: {
    readonly name: string;
    readonly value: string;
    readonly options: ReadonlyArray<ModelOption>;
    readonly onChange: (value: string) => SettingsMsg;
  },
) => {
  const known = opts.options.some((m) => m.id === opts.value);
  const selectValue = known ? opts.value : CUSTOM_SENTINEL;
  return h.div.class("space-y-2").children(
    h.label.class("block space-y-1").children(
      h.span.class("text-[13px] font-semibold text-muted-foreground").children("Model"),
      h.select
        .class("w-full rounded-xl border border-border bg-black px-3 py-2 text-[15px] outline-none focus:border-accent")
        .attr("name", opts.name)
        .prop("value", selectValue)
        .on("change", ({ value }) => opts.onChange(value === CUSTOM_SENTINEL ? opts.value || "custom-model" : value))
        .children(
          opts.options.map((m) =>
            h.option
              .key(m.id || "__default__")
              .attr("value", m.id)
              .prop("selected", selectValue === m.id)
              .children(m.id ? `${m.label} (${m.id})` : m.label),
          ),
          h.option
            .key(CUSTOM_SENTINEL)
            .attr("value", CUSTOM_SENTINEL)
            .prop("selected", selectValue === CUSTOM_SENTINEL)
            .children("Custom model ID…"),
        ),
    ),
    !known &&
      h.input
        .class("w-full rounded-xl border border-border bg-transparent px-3 py-2 font-mono text-[14px] outline-none focus:border-accent")
        .attrs({ name: `${opts.name}Custom`, placeholder: "Enter exact model ID (e.g. gemini-4-neon-medium)" })
        .prop("value", opts.value)
        .on("input", ({ value }) => opts.onChange(value)),
  );
};

export const AgentsSettingsPageNoDeps = Html.component({
  name: "AgentsSettingsPage",
  props: Schema.Struct({}),
  model: Schema.Struct({
    mode: Schema.Literals(["list", "create", "edit", "dispatcher", "pool"]),
    poolDraft: Schema.NullOr(PoolConfig),
    editing: Schema.NullOr(Schema.String),
    draft: ConfiguredAgent,
    dispatcherDraft: DispatcherConfig,
    saving: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: SettingsMessage,
  queries: {
    agents: { query: GetAgents, args: () => ({}) },
    models: { query: GetModels, args: () => ({}) },
  },
}).make({
  init: () => ({
    mode: "list" as const,
    editing: null,
    draft: emptyDraft(),
    dispatcherDraft: defaultDispatcherDraft(),
    poolDraft: null,
    saving: false,
    error: null,
  }),
  update: {
    ClickedNew: ($) => $.evolve({ mode: "create", editing: null, draft: emptyDraft(), error: null }),
    ClickedEdit: ($, { handle }) => {
      const roster = AsyncResult.isSuccess($.queries.agents) ? $.queries.agents.value : null;
      const agent = roster?.config.agents.find((a) => a.handle === handle);
      return agent ? $.evolve({ mode: "edit", editing: handle, draft: { ...agent }, error: null }) : $.evolve({ error: `No agent @${handle}` });
    },
    ClickedEditDispatcher: ($) => {
      const roster = AsyncResult.isSuccess($.queries.agents) ? $.queries.agents.value : null;
      return $.evolve({ mode: "dispatcher", editing: null, dispatcherDraft: defaultDispatcherDraft(roster?.config), error: null });
    },
    ClickedEditPool: ($) => {
      if (!AsyncResult.isSuccess($.queries.agents)) return $.model;
      return $.evolve({ mode: "pool", poolDraft: effectivePool($.queries.agents.value.config), error: null });
    },
    UpdatedPool: ($, { pool }) => $.evolve({ poolDraft: pool, error: null }),
    RequestedSavePool: ($) => {
      if ($.model.saving || !$.model.poolDraft || !AsyncResult.isSuccess($.queries.agents)) return $.model;
      const config = { ...$.queries.agents.value.config, pool: $.model.poolDraft };
      return $.evolve({ saving: true, error: null }).run(SaveSettings.make({ config }));
    },
    ClickedCancel: ($) => $.evolve({ mode: "list", poolDraft: null, editing: null, draft: emptyDraft(), error: null }),
    ClickedDelete: ($) =>
      $.model.editing === null ? $.model : $.evolve({ saving: true, error: null }).run(DeleteAgent.make({ handle: $.model.editing })),
    UpdatedField: ($, { field, value }) => {
      if (field === "runtime") {
        const { runtime: _drop, ...rest } = $.model.draft;
        return $.evolve({ draft: value === "session" || value === "t3" || value === "hc" ? { ...rest, runtime: value } : rest, error: null });
      }
      if (field === "sessionScope") {
        const { sessionScope: _drop, ...rest } = $.model.draft;
        return $.evolve({ draft: value === "agent" || value === "thread" ? { ...rest, sessionScope: value } : rest, error: null });
      }
      if (field === "kind") {
        const kind = value as typeof AgentKind.Type;
        const model = kind === "claude" ? "sonnet" : kind === "grok" ? "grok-4.6" : "";
        return $.evolve({ draft: { ...$.model.draft, kind, model }, error: null });
      }
      if (field === "cwd") {
        const { cwd: _drop, ...rest } = $.model.draft;
        return $.evolve({ draft: value ? { ...rest, cwd: value } : rest, error: null });
      }
      if (!(field in $.model.draft)) return $.model;
      return $.evolve({ draft: { ...$.model.draft, [field]: value }, error: null });
    },
    UpdatedDispatcherField: ($, { field, value }) => {
      if (field === "kind") {
        const kind = value as typeof AgentKind.Type;
        const model = kind === "claude" ? "opus" : kind === "grok" ? "grok-4.6" : "";
        return $.evolve({ dispatcherDraft: { ...$.model.dispatcherDraft, kind, model }, error: null });
      }
      if (field === "model") return $.evolve({ dispatcherDraft: { ...$.model.dispatcherDraft, model: value }, error: null });
      if (field === "sessionScope") {
        return $.evolve({ dispatcherDraft: { ...$.model.dispatcherDraft, sessionScope: value as SessionScope }, error: null });
      }
      if (field === "role") {
        const { role: _drop, ...rest } = $.model.dispatcherDraft;
        return $.evolve({ dispatcherDraft: value.trim() ? { ...rest, role: value } : rest, error: null });
      }
      return $.model;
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
    RequestedSaveDispatcher: ($) => {
      const roster = AsyncResult.isSuccess($.queries.agents) ? $.queries.agents.value : null;
      if ($.model.saving || !roster) return $.model;
      return $.evolve({ saving: true, error: null }).run(
        SaveSettings.make({ config: { ...roster.config, dispatcher: $.model.dispatcherDraft } }),
      );
    },
    Saved: ($) => $.evolve({ mode: "list", poolDraft: null, editing: null, draft: emptyDraft(), saving: false, error: null }),
    Failed: ($, { reason }) => $.evolve({ saving: false, error: reason }),
  },
  head: () => [Head.title("Agents")],
  view: (h, model) => {
    const catalog = AsyncResult.isSuccess(h.queries.models) ? h.queries.models.value : fallbackModels;
    return h.div(
      PageHeader(h, { title: "Agents", subtitle: "Choose who answers your posts and when to use workers.", back: true }),
      AsyncResult.match(h.queries.agents, {
        onInitial: () => LoadingRows(h, 4),
        onFailure: ({ cause }) => ErrorNotice(h, "Couldn't load agents.", String(cause)),
        onSuccess: ({ value }) =>
          model.mode === "list"
            ? h.div.children(
                DispatcherSummaryCard(h, value.config),
                PoolSummary(h, effectivePool(value.config), defaultDispatcherDraft(value.config), SettingsMessage.ClickedEditPool()),
                h.div.class("flex items-center justify-between gap-3 px-4 pt-5 pb-3").children(
                  h.div.children(
                    h.h2.class("font-semibold").children("Named specialists"),
                    h.p.class("text-[13px] text-muted-foreground").children("Optional agents you can @mention directly."),
                  ),
                  h.button
                    .class("shrink-0 rounded-full border border-border px-3 py-1.5 text-sm font-semibold hover:bg-white/10")
                    .attr("type", "button")
                    .on("click", SettingsMessage.ClickedNew())
                    .children("Add specialist"),
                ),
                value.agents.length === 0
                  ? h.p.class("px-4 pb-4 text-sm text-muted-foreground").children("No specialists configured.")
                  : h.ul.children(value.agents.map((agent) => AgentEditRow(h, agent))),
              )
            : model.mode === "pool" && model.poolDraft
              ? h.form.class("space-y-4 p-4").on("submit", SettingsMessage.RequestedSavePool()).children(
                  h.fieldset.class("min-w-0").prop("disabled", model.saving).children(
                    PoolSettings(h, model.poolDraft, defaultDispatcherDraft(value.config), catalog, pool => SettingsMessage.UpdatedPool({ pool })),
                  ),
                  SaveActions(h, model, "Save pool"),
                )
              : model.mode === "dispatcher"
                ? DispatcherForm(h, model, catalog)
                : AgentForm(h, model, catalog),
      }),
    );
  },
});

const DispatcherSummaryCard = (h: Html.H<SettingsMsg>, config: AgentsConfig) => {
  const disp = defaultDispatcherDraft(config);
  return h.section.class("flex items-center gap-3 border-b border-border bg-[#16181c]/50 px-4 py-3.5").children(
    h.span.class("flex size-10 shrink-0 items-center justify-center rounded-full bg-accent/15 text-lg").children("🧠"),
    h.div.class("min-w-0 flex-1").children(
      h.div.class("flex flex-wrap items-center gap-2").children(
        h.span.class("font-bold").children("Primary agent"),
        h.span.class("rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-semibold uppercase").children(kindLabel[disp.kind]),
        h.span.class("font-mono text-[12px] text-accent").children(`session (${disp.sessionScope ?? "agent"})`),
      ),
      h.p.class("truncate text-[13px] text-muted-foreground").children(
        `@dispatcher · ${disp.model.trim() || "CLI default"}`,
      ),
    ),
    h.button
      .class("rounded-full px-3 py-1 text-[15px] font-semibold hover:bg-white/10")
      .attrs({ type: "button" })
      .on("click", SettingsMessage.ClickedEditDispatcher())
      .children("Edit"),
  );
};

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
        h.span
          .class("font-mono text-[12px] text-muted-foreground")
          .children(
            agent.effectiveRuntime === "session"
              ? `session${agent.sessionTurns ? ` · ${agent.sessionTurns}t` : ""}`
              : agent.effectiveRuntime === "t3"
                ? "T3"
                : `hc ${agent.hcName}`,
          ),
      ),
      h.p
        .class("truncate text-[13px] text-muted-foreground")
        .children(
          `@${agent.handle} · ${agent.model.trim() || "default"} · ${statusText(agent)}${agent.routable ? "" : " · mention only"} · ${agent.effectiveRuntime}`,
        ),
    ),
    h.button
      .class("rounded-full px-3 py-1 text-[15px] font-semibold hover:bg-white/10")
      .attrs({ type: "button" })
      .on("click", SettingsMessage.ClickedEdit({ handle: agent.handle }))
      .children("Edit"),
  );

type FormModel = {
  mode: "create" | "edit" | "list" | "dispatcher" | "pool";
  editing: string | null;
  draft: ConfiguredAgent;
  dispatcherDraft: DispatcherConfig;
  saving: boolean;
  error: string | null;
};

const DispatcherForm = (h: Html.H<SettingsMsg>, model: FormModel, catalog: ModelsCatalog) =>
  h.form.class("space-y-3 px-4 py-4").on("submit", SettingsMessage.RequestedSaveDispatcher()).children(
    h.h2.class("text-lg font-bold").children("Primary agent"),
    h.p.class("text-[14px] text-muted-foreground").children("@dispatcher answers untagged posts and coordinates workers."),
    h.label.class("block space-y-1").children(
      h.span.class("text-[13px] font-semibold text-muted-foreground").children("Provider"),
      h.select
        .class("w-full rounded-xl border border-border bg-black px-3 py-2 text-[15px] outline-none focus:border-accent")
        .attr("name", "dispatcherKind")
        .prop("value", model.dispatcherDraft.kind)
        .on("change", ({ value }) => SettingsMessage.UpdatedDispatcherField({ field: "kind", value }))
        .children(
          h.option.attr("value", "claude").prop("selected", model.dispatcherDraft.kind === "claude").children("Claude"),
          h.option.attr("value", "codex").prop("selected", model.dispatcherDraft.kind === "codex").children("Codex"),
          h.option.attr("value", "grok").prop("selected", model.dispatcherDraft.kind === "grok").children("Grok"),
          h.option.attr("value", "agy").prop("selected", model.dispatcherDraft.kind === "agy").children("agy"),
        ),
    ),
    ModelPicker(h, {
      name: "dispatcherModel",
      value: model.dispatcherDraft.model,
      options: catalog[model.dispatcherDraft.kind],
      onChange: (value) => SettingsMessage.UpdatedDispatcherField({ field: "model", value }),
    }),
    h.label.class("block space-y-1").children(
      h.span.class("text-[13px] font-semibold text-muted-foreground").children("Persistent memory scope"),
      h.select
        .class("w-full rounded-xl border border-border bg-black px-3 py-2 text-[15px] outline-none focus:border-accent")
        .attr("name", "dispatcherScope")
        .prop("value", model.dispatcherDraft.sessionScope ?? "agent")
        .on("change", ({ value }) => SettingsMessage.UpdatedDispatcherField({ field: "sessionScope", value }))
        .children(
          h.option.attr("value", "agent").prop("selected", model.dispatcherDraft.sessionScope === "agent").children("Agent-wide continuous chat (remembers across threads)"),
          h.option.attr("value", "thread").prop("selected", model.dispatcherDraft.sessionScope === "thread").children("Per-thread session (isolated per root post)"),
        ),
    ),
    h.label.class("block space-y-1").children(
      h.span.class("text-[13px] font-semibold text-muted-foreground").children("Custom role / persona (optional)"),
      h.textarea
        .class("min-h-24 w-full rounded-xl border border-border bg-transparent px-3 py-2 text-[15px] outline-none focus:border-accent")
        .attrs({ name: "dispatcherRole", rows: "3", placeholder: "Default persistent chief-of-staff dispatcher" })
        .prop("value", model.dispatcherDraft.role ?? "")
        .on("input", ({ value }) => SettingsMessage.UpdatedDispatcherField({ field: "role", value })),
    ),
    SaveActions(h, model, "Save primary"),
  );

const SaveActions = (h: Html.H<SettingsMsg>, model: FormModel, label: string) =>
  h.div.class("space-y-2").children(
    model.error !== null && h.p.class("text-[13px] text-[#f4212e]").attr("role", "alert").children(model.error),
    h.div.class("flex items-center gap-3 pt-2").children(
      h.button
        .class("rounded-full bg-accent px-5 py-2 text-[15px] font-bold text-white hover:bg-accent-hover disabled:opacity-50")
        .attrs({ type: "submit", ...(model.saving ? { disabled: "true" } : {}) })
        .children(model.saving ? "Saving…" : label),
      h.button
        .class("rounded-full px-4 py-2 text-[15px] font-semibold hover:bg-white/10")
        .attrs({ type: "button" })
        .prop("disabled", model.saving)
        .on("click", SettingsMessage.ClickedCancel())
        .children("Cancel"),
    ),
  );

const AgentForm = (h: Html.H<SettingsMsg>, model: FormModel, catalog: ModelsCatalog) =>
  h.form.class("space-y-3 px-4 py-4").on("submit", SettingsMessage.RequestedSave()).children(
    h.h2.class("text-lg font-bold").children(model.mode === "edit" ? "Edit specialist" : "Add specialist"),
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
        .class("w-full rounded-xl border border-border bg-black px-3 py-2 text-[15px] outline-none focus:border-accent")
        .attr("name", "runtime")
        .prop("value", model.draft.runtime ?? "")
        .on("change", ({ value }) => SettingsMessage.UpdatedField({ field: "runtime", value }))
        .children(
          h.option.attr("value", "").prop("selected", model.draft.runtime === undefined).children("Default (hc)"),
          h.option.attr("value", "session").prop("selected", model.draft.runtime === "session").children("Persistent session (headless, resumable)"),
          h.option.attr("value", "hc").prop("selected", model.draft.runtime === "hc").children("hc (live attachable terminal)"),
          model.draft.kind !== "agy" &&
            h.option.attr("value", "t3").prop("selected", model.draft.runtime === "t3").children("T3 Code"),
        ),
    ),
    model.draft.runtime === "session" &&
      h.label.class("block space-y-1").children(
        h.span.class("text-[13px] font-semibold text-muted-foreground").children("Session scope"),
        h.select
          .class("w-full rounded-xl border border-border bg-black px-3 py-2 text-[15px] outline-none focus:border-accent")
          .attr("name", "sessionScope")
          .prop("value", model.draft.sessionScope ?? "agent")
          .on("change", ({ value }) => SettingsMessage.UpdatedField({ field: "sessionScope", value }))
          .children(
            h.option.attr("value", "agent").children("Agent-wide continuous chat"),
            h.option.attr("value", "thread").children("Per-thread persistent session"),
          ),
      ),
    ModelPicker(h, {
      name: "model",
      value: model.draft.model,
      options: catalog[model.draft.kind],
      onChange: (value) => SettingsMessage.UpdatedField({ field: "model", value }),
    }),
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

export const AgentsSettingsPage = AgentsSettingsPageNoDeps.pipe(
  Component.provide(Layer.mergeAll(SaveAgent.layer, DeleteAgent.layer, SaveSettings.layer)),
);
