import { Command, Component, UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { KeyboardAvoidingView, RefreshControl, Switch } from "@effect/ui-native/kit"
import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"

import { FeedError } from "../../src/domain/Feed.ts"
import { GetAgents } from "../../src/queries/GetAgents.ts"
import { GetModels } from "../../src/queries/GetModels.ts"
import { GetPool } from "../../src/queries/Pool.ts"
import { FeedApi } from "../../src/services/FeedApi.ts"
import {
  AgentKind,
  AgentsConfig,
  AgentsRoster,
  ConfiguredAgent,
  DispatcherConfig,
  effectivePool,
  PoolConfig,
  SessionScope,
  type AgentView,
  type ModelsCatalog,
} from "../../src/shared/agents.ts"
import { ModelPicker } from "../components/ModelPicker.ts"
import { PageHeader } from "../components/PageHeader.ts"
import { PoolSettingsView, PoolSummaryView } from "../components/PoolSettings.ts"
import { PoolCardView } from "../components/RunningStatus.ts"
import { RefreshAll } from "../services/sse.ts"
import { SelectPicker } from "../ui/Picker.ts"
import {
  ActionButton,
  colors,
  ErrorNoticeView,
  inputStyle,
  LoadingRowsView,
  PillBadge,
  rowStyle,
} from "../ui/theme.ts"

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
})

const defaultDispatcherDraft = (config?: AgentsConfig): DispatcherConfig => ({
  ...config?.dispatcher,
  kind: config?.dispatcher?.kind ?? "claude",
  model: config?.dispatcher?.model ?? "opus",
  sessionScope: config?.dispatcher?.sessionScope ?? "agent",
})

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
  PullRefresh: {},
})

class SaveSettingsCmd extends Command.Service<SaveSettingsCmd>()("feed-native/SaveSettings", {
  args: { config: AgentsConfig },
  success: SettingsMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi
      return ({ config }) =>
        api.putAgents(config).pipe(
          Effect.match({
            onSuccess: (roster) => SettingsMessage.Saved({ roster }),
            onFailure: (error: FeedError) => SettingsMessage.Failed({ reason: error.reason }),
          }),
        )
    }),
  )
}

class SaveAgentCmd extends Command.Service<SaveAgentCmd>()("feed-native/SaveAgent", {
  args: { mode: Schema.Literals(["create", "edit"]), handle: Schema.String, draft: ConfiguredAgent },
  success: SettingsMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi
      return ({ mode, handle, draft }) =>
        (mode === "create" ? api.addAgent(draft) : api.patchAgent(handle, draft)).pipe(
          Effect.match({
            onSuccess: (roster) => SettingsMessage.Saved({ roster }),
            onFailure: (error: FeedError) => SettingsMessage.Failed({ reason: error.reason }),
          }),
        )
    }),
  )
}

class DeleteAgentCmd extends Command.Service<DeleteAgentCmd>()("feed-native/DeleteAgent", {
  args: { handle: Schema.String },
  success: SettingsMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi
      return ({ handle }) =>
        api.deleteAgent(handle).pipe(
          Effect.match({
            onSuccess: (roster) => SettingsMessage.Saved({ roster }),
            onFailure: (error: FeedError) => SettingsMessage.Failed({ reason: error.reason }),
          }),
        )
    }),
  )
}

const kindLabel: Record<typeof AgentKind.Type, string> = {
  claude: "Claude",
  grok: "Grok",
  codex: "Codex",
  agy: "agy",
}

const kindOptions = [
  { value: "claude", label: "Claude" },
  { value: "codex", label: "Codex" },
  { value: "grok", label: "Grok" },
  { value: "agy", label: "agy" },
]

const scopeOptions = [
  { value: "agent", label: "Agent-wide continuous chat", detail: "Remembers across threads" },
  { value: "thread", label: "Per-thread session", detail: "Isolated per root post" },
]

const fallbackModels: ModelsCatalog = { claude: [], grok: [], codex: [], agy: [] }

const statusText = (agent: AgentView): string => {
  if (!agent.enabled) return "off"
  if (agent.needsLogin) return "needs login"
  if (agent.status === "blocked") return "blocked"
  if (agent.live) return agent.status
  return "offline"
}

export const AgentsSettingsPage = Native.component({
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
    pool: { query: GetPool, args: () => ({}) },
  },
})
  .make({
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
      PullRefresh: ($) => $.run(RefreshAll.make({}).pipe(Command.asNoop)),
      ClickedNew: ($) => $.evolve({ mode: "create", editing: null, draft: emptyDraft(), error: null }),
      ClickedEdit: ($, { handle }) => {
        const roster = AsyncResult.isSuccess($.queries.agents) ? $.queries.agents.value : null
        const agent = roster?.config.agents.find((a) => a.handle === handle)
        return agent
          ? $.evolve({ mode: "edit", editing: handle, draft: { ...agent }, error: null })
          : $.evolve({ error: `No agent @${handle}` })
      },
      ClickedEditDispatcher: ($) => {
        const roster = AsyncResult.isSuccess($.queries.agents) ? $.queries.agents.value : null
        return $.evolve({
          mode: "dispatcher",
          editing: null,
          dispatcherDraft: defaultDispatcherDraft(roster?.config),
          error: null,
        })
      },
      ClickedEditPool: ($) => {
        if (!AsyncResult.isSuccess($.queries.agents)) return $.model
        return $.evolve({ mode: "pool", poolDraft: effectivePool($.queries.agents.value.config), error: null })
      },
      UpdatedPool: ($, { pool }) => $.evolve({ poolDraft: pool, error: null }),
      RequestedSavePool: ($) => {
        if ($.model.saving || !$.model.poolDraft || !AsyncResult.isSuccess($.queries.agents)) return $.model
        const config = { ...$.queries.agents.value.config, pool: $.model.poolDraft }
        return $.evolve({ saving: true, error: null }).run(SaveSettingsCmd.make({ config }))
      },
      ClickedCancel: ($) =>
        $.evolve({ mode: "list", poolDraft: null, editing: null, draft: emptyDraft(), error: null }),
      ClickedDelete: ($) =>
        $.model.editing === null
          ? $.model
          : $.evolve({ saving: true, error: null }).run(DeleteAgentCmd.make({ handle: $.model.editing })),
      UpdatedField: ($, { field, value }) => {
        if (field === "runtime") {
          const { runtime: _drop, ...rest } = $.model.draft
          return $.evolve({
            draft: value === "session" || value === "t3" || value === "hc" ? { ...rest, runtime: value } : rest,
            error: null,
          })
        }
        if (field === "sessionScope") {
          const { sessionScope: _drop, ...rest } = $.model.draft
          return $.evolve({
            draft: value === "agent" || value === "thread" ? { ...rest, sessionScope: value } : rest,
            error: null,
          })
        }
        if (field === "kind") {
          const kind = value as typeof AgentKind.Type
          const model = kind === "claude" ? "sonnet" : kind === "grok" ? "grok-4.6" : ""
          return $.evolve({ draft: { ...$.model.draft, kind, model }, error: null })
        }
        if (field === "cwd") {
          const { cwd: _drop, ...rest } = $.model.draft
          return $.evolve({ draft: value ? { ...rest, cwd: value } : rest, error: null })
        }
        if (!(field in $.model.draft)) return $.model
        return $.evolve({ draft: { ...$.model.draft, [field]: value }, error: null })
      },
      UpdatedDispatcherField: ($, { field, value }) => {
        if (field === "kind") {
          const kind = value as typeof AgentKind.Type
          const model = kind === "claude" ? "opus" : kind === "grok" ? "grok-4.6" : ""
          return $.evolve({ dispatcherDraft: { ...$.model.dispatcherDraft, kind, model }, error: null })
        }
        if (field === "model") return $.evolve({ dispatcherDraft: { ...$.model.dispatcherDraft, model: value }, error: null })
        if (field === "sessionScope") {
          return $.evolve({
            dispatcherDraft: { ...$.model.dispatcherDraft, sessionScope: value as SessionScope },
            error: null,
          })
        }
        if (field === "role") {
          const { role: _drop, ...rest } = $.model.dispatcherDraft
          return $.evolve({ dispatcherDraft: value.trim() ? { ...rest, role: value } : rest, error: null })
        }
        return $.model
      },
      Toggled: ($, { field, value }) => $.evolve({ draft: { ...$.model.draft, [field]: value }, error: null }),
      RequestedSave: ($) =>
        $.model.saving
          ? $.model
          : $.evolve({ saving: true, error: null }).run(
              SaveAgentCmd.make({
                mode: $.model.mode === "create" ? "create" : "edit",
                handle: $.model.editing ?? $.model.draft.handle,
                draft: $.model.draft,
              }),
            ),
      RequestedSaveDispatcher: ($) => {
        const roster = AsyncResult.isSuccess($.queries.agents) ? $.queries.agents.value : null
        if ($.model.saving || !roster) return $.model
        return $.evolve({ saving: true, error: null }).run(
          SaveSettingsCmd.make({ config: { ...roster.config, dispatcher: $.model.dispatcherDraft } }),
        )
      },
      Saved: ($) =>
        $.evolve({ mode: "list", poolDraft: null, editing: null, draft: emptyDraft(), saving: false, error: null }),
      Failed: ($, { reason }) => $.evolve({ saving: false, error: reason }),
    },
    view: (h, model) => {
      const catalog: ModelsCatalog = AsyncResult.isSuccess(h.queries.models)
        ? h.queries.models.value
        : AsyncResult.isFailure(h.queries.models)
          ? {
              ...fallbackModels,
              sources: {
                claude: "Catalog unavailable",
                grok: "Catalog unavailable",
                codex: "Catalog unavailable",
                agy: "Catalog unavailable",
              },
            }
          : fallbackModels

      const fieldInput = (
        label: string,
        field: string,
        value: string,
        opts: { multiline?: boolean; disabled?: boolean; placeholder?: string } = {},
      ) =>
        h.view.style({ gap: 4 }).children(
          h.text.style({ color: colors.muted, fontSize: 12, fontWeight: "600" }).children(label),
          h.input
            .key(`agent-field-${field}-${model.mode}-${model.editing ?? "new"}`)
            .value(value)
            .placeholder(opts.placeholder ?? label)
            .prop("placeholderTextColor", colors.muted)
            .prop("multiline", opts.multiline ?? false)
            .prop("editable", !(opts.disabled || model.saving))
            .prop("autoCapitalize", field === "handle" || field === "color" || field === "cwd" ? "none" : "sentences")
            .style({ ...inputStyle, ...(opts.multiline ? { minHeight: 84 } : {}), opacity: opts.disabled ? 0.5 : 1 })
            .on("input", ({ value: next }) => SettingsMessage.UpdatedField({ field, value: next })),
        )

      const saveBar = (saveLabel: string, onSave: typeof SettingsMessage.Type, showDelete = false) =>
        h.view.style({ gap: 8, paddingTop: 6 }).children(
          model.error ? h.text.style({ color: colors.redSoft, fontSize: 13 }).children(model.error) : null,
          h.view.style({ ...rowStyle, gap: 10, flexWrap: "wrap" }).children(
            ActionButton(h, {
              label: model.saving ? "Saving…" : saveLabel,
              variant: "primary",
              disabled: model.saving,
              onPress: onSave,
            }),
            ActionButton(h, {
              label: "Cancel",
              variant: "secondary",
              disabled: model.saving,
              onPress: SettingsMessage.ClickedCancel(),
            }),
            showDelete
              ? ActionButton(h, {
                  label: "Delete",
                  variant: "danger",
                  disabled: model.saving,
                  onPress: SettingsMessage.ClickedDelete(),
                })
              : null,
          ),
        )

      return KeyboardAvoidingView(h, {
        props: { behavior: "padding" },
        view: (k) =>
          k.root(h.view.style({ flex: 1, backgroundColor: colors.bg })).children(
            PageHeader(h, {
              key: "agents-header",
              props: { title: "Agents", subtitle: "Primary, execution pool & named specialists" },
            }),
            h.scroll
              .style({ flex: 1 })
              .prop("keyboardShouldPersistTaps", "handled")
              .children(
                RefreshControl(h)
                  .refreshing(AsyncResult.isWaiting(h.queries.agents))
                  .style({ tintColor: colors.accent })
                  .on("refresh", SettingsMessage.PullRefresh()),
                AsyncResult.match(h.queries.agents, {
                  onInitial: () => LoadingRowsView(h, "Loading agents…"),
                  onFailure: ({ cause }) => ErrorNoticeView(h, "Couldn't load agents.", String(cause)),
                  onSuccess: ({ value }) => {
                    if (model.mode === "pool" && model.poolDraft) {
                      return h.view.style({ padding: 16, gap: 14, paddingBottom: 80 }).children(
                        PoolSettingsView(
                          h,
                          model.poolDraft,
                          defaultDispatcherDraft(value.config),
                          catalog,
                          model.saving,
                          (pool) => SettingsMessage.UpdatedPool({ pool }),
                        ),
                        saveBar("Save pool", SettingsMessage.RequestedSavePool()),
                      )
                    }
                    if (model.mode === "dispatcher") {
                      return h.view.style({ padding: 16, gap: 12, paddingBottom: 80 }).children(
                        h.text.style({ color: colors.ink, fontSize: 18, fontWeight: "800" }).children("Primary agent"),
                        h.text
                          .style({ color: colors.muted, fontSize: 13 })
                          .children("@dispatcher answers untagged posts and coordinates workers."),
                        SelectPicker(h, {
                          key: "disp-kind",
                          props: {
                            label: "Provider",
                            title: "Primary provider",
                            value: model.dispatcherDraft.kind,
                            disabled: model.saving,
                            options: kindOptions,
                          },
                          onEmit: {
                            Selected: ({ value: v }) =>
                              SettingsMessage.UpdatedDispatcherField({ field: "kind", value: v }),
                          },
                        }),
                        ModelPicker(h, {
                          key: "disp-model",
                          props: {
                            name: "dispatcherModel",
                            value: model.dispatcherDraft.model,
                            kind: model.dispatcherDraft.kind,
                            catalog,
                            disabled: model.saving,
                          },
                          onEmit: {
                            Changed: ({ value: v }) =>
                              SettingsMessage.UpdatedDispatcherField({ field: "model", value: v }),
                          },
                        }),
                        SelectPicker(h, {
                          key: "disp-scope",
                          props: {
                            label: "Persistent memory scope",
                            title: "Persistent memory scope",
                            value: model.dispatcherDraft.sessionScope ?? "agent",
                            disabled: model.saving,
                            options: scopeOptions,
                          },
                          onEmit: {
                            Selected: ({ value: v }) =>
                              SettingsMessage.UpdatedDispatcherField({ field: "sessionScope", value: v }),
                          },
                        }),
                        h.view.style({ gap: 4 }).children(
                          h.text
                            .style({ color: colors.muted, fontSize: 12, fontWeight: "600" })
                            .children("Custom role / persona (optional)"),
                          h.input
                            .key("disp-role")
                            .value(model.dispatcherDraft.role ?? "")
                            .placeholder("Default persistent chief-of-staff dispatcher")
                            .prop("placeholderTextColor", colors.muted)
                            .prop("multiline", true)
                            .prop("editable", !model.saving)
                            .style({ ...inputStyle, minHeight: 84 })
                            .on("input", ({ value: v }) =>
                              SettingsMessage.UpdatedDispatcherField({ field: "role", value: v }),
                            ),
                        ),
                        saveBar("Save primary", SettingsMessage.RequestedSaveDispatcher()),
                      )
                    }
                    if (model.mode === "create" || model.mode === "edit") {
                      const runtimeOptions = [
                        { value: "", label: "Default (hc)" },
                        { value: "session", label: "Persistent session (headless, resumable)" },
                        { value: "hc", label: "hc (live attachable terminal)" },
                        ...(model.draft.kind !== "agy" ? [{ value: "t3", label: "T3 Code" }] : []),
                      ]
                      return h.view.style({ padding: 16, gap: 12, paddingBottom: 80 }).children(
                        h.text
                          .style({ color: colors.ink, fontSize: 18, fontWeight: "800" })
                          .children(model.mode === "edit" ? "Edit specialist" : "Add specialist"),
                        fieldInput("Handle", "handle", model.draft.handle, { disabled: model.mode === "edit" }),
                        fieldInput("Name", "name", model.draft.name),
                        fieldInput("Avatar (emoji or initials)", "avatar", model.draft.avatar),
                        fieldInput("Color (#hex)", "color", model.draft.color),
                        SelectPicker(h, {
                          key: "agent-kind",
                          props: {
                            label: "Kind",
                            title: "Agent provider",
                            value: model.draft.kind,
                            disabled: model.saving,
                            options: kindOptions,
                          },
                          onEmit: { Selected: ({ value: v }) => SettingsMessage.UpdatedField({ field: "kind", value: v }) },
                        }),
                        SelectPicker(h, {
                          key: "agent-runtime",
                          props: {
                            label: "Runtime",
                            title: "Agent runtime",
                            value: model.draft.runtime ?? "",
                            disabled: model.saving,
                            options: runtimeOptions,
                          },
                          onEmit: { Selected: ({ value: v }) => SettingsMessage.UpdatedField({ field: "runtime", value: v }) },
                        }),
                        model.draft.runtime === "session"
                          ? SelectPicker(h, {
                              key: "agent-scope",
                              props: {
                                label: "Session scope",
                                title: "Session scope",
                                value: model.draft.sessionScope ?? "agent",
                                disabled: model.saving,
                                options: scopeOptions,
                              },
                              onEmit: {
                                Selected: ({ value: v }) => SettingsMessage.UpdatedField({ field: "sessionScope", value: v }),
                              },
                            })
                          : null,
                        ModelPicker(h, {
                          key: "agent-model",
                          props: {
                            name: "model",
                            value: model.draft.model,
                            kind: model.draft.kind,
                            catalog,
                            disabled: model.saving,
                          },
                          onEmit: { Changed: ({ value: v }) => SettingsMessage.UpdatedField({ field: "model", value: v }) },
                        }),
                        fieldInput("Working folder (empty = FEED_PROJECTS_DIR)", "cwd", model.draft.cwd ?? ""),
                        fieldInput("Role / system prompt", "role", model.draft.role, { multiline: true }),
                        h.view
                          .style({
                            ...rowStyle,
                            justifyContent: "space-between",
                            borderRadius: 12,
                            borderWidth: 1,
                            borderColor: colors.border,
                            backgroundColor: colors.surface,
                            paddingHorizontal: 12,
                            paddingVertical: 10,
                          })
                          .children(
                            h.text.style({ color: colors.ink, fontSize: 14 }).children("Enabled"),
                            Switch(h, {
                              props: {
                                checked: model.draft.enabled,
                                disabled: model.saving,
                                trackColor: { false: colors.border, true: colors.emerald },
                              },
                              onToggle: ({ checked }) => SettingsMessage.Toggled({ field: "enabled", value: checked }),
                            }),
                          ),
                        h.view
                          .style({
                            ...rowStyle,
                            justifyContent: "space-between",
                            borderRadius: 12,
                            borderWidth: 1,
                            borderColor: colors.border,
                            backgroundColor: colors.surface,
                            paddingHorizontal: 12,
                            paddingVertical: 10,
                          })
                          .children(
                            h.text
                              .style({ color: colors.ink, fontSize: 14, flex: 1 })
                              .children("Dispatcher may route to this agent"),
                            Switch(h, {
                              props: {
                                checked: model.draft.routable,
                                disabled: model.saving,
                                trackColor: { false: colors.border, true: colors.emerald },
                              },
                              onToggle: ({ checked }) => SettingsMessage.Toggled({ field: "routable", value: checked }),
                            }),
                          ),
                        saveBar("Save", SettingsMessage.RequestedSave(), model.mode === "edit"),
                      )
                    }

                    const disp = defaultDispatcherDraft(value.config)
                    return h.view.style({ paddingBottom: 80 }).children(
                      h.view
                        .style({
                          ...rowStyle,
                          gap: 12,
                          borderBottomWidth: 1,
                          borderColor: colors.border,
                          backgroundColor: colors.surface,
                          paddingHorizontal: 16,
                          paddingVertical: 14,
                        })
                        .children(
                          h.view
                            .style({
                              width: 40,
                              height: 40,
                              borderRadius: 20,
                              backgroundColor: colors.accentBg,
                              alignItems: "center",
                              justifyContent: "center",
                            })
                            .children(h.text.style({ fontSize: 20 }).children("🧠")),
                          h.view.style({ flex: 1, gap: 3 }).children(
                            h.view.style({ ...rowStyle, gap: 6, flexWrap: "wrap" }).children(
                              h.text.style({ color: colors.ink, fontSize: 15, fontWeight: "700" }).children("Primary agent"),
                              PillBadge(h, kindLabel[disp.kind]),
                              h.text
                                .style({ color: colors.accent, fontFamily: "Menlo", fontSize: 11 })
                                .children(`session (${disp.sessionScope ?? "agent"})`),
                            ),
                            h.text
                              .style({ color: colors.muted, fontSize: 13 })
                              .children(`@dispatcher · ${disp.model.trim() || "CLI default"}`),
                          ),
                          ActionButton(h, {
                            label: "Edit",
                            variant: "secondary",
                            compact: true,
                            onPress: SettingsMessage.ClickedEditDispatcher(),
                          }),
                        ),
                      PoolSummaryView(
                        h,
                        effectivePool(value.config),
                        disp,
                        SettingsMessage.ClickedEditPool(),
                      ),
                      AsyncResult.isSuccess(h.queries.pool)
                        ? h.view.style({ padding: 14 }).children(PoolCardView(h, h.queries.pool.value, []))
                        : null,
                      h.view
                        .style({
                          ...rowStyle,
                          justifyContent: "space-between",
                          gap: 10,
                          paddingHorizontal: 16,
                          paddingTop: 12,
                          paddingBottom: 10,
                          borderTopWidth: 1,
                          borderColor: colors.border,
                        })
                        .children(
                          h.view.style({ flex: 1 }).children(
                            h.text.style({ color: colors.ink, fontSize: 16, fontWeight: "700" }).children("Named specialists"),
                            h.text
                              .style({ color: colors.muted, fontSize: 12 })
                              .children("Optional agents you can @mention directly."),
                          ),
                          ActionButton(h, {
                            label: "Add specialist",
                            variant: "secondary",
                            compact: true,
                            onPress: SettingsMessage.ClickedNew(),
                          }),
                        ),
                      value.agents.length === 0
                        ? h.text
                            .style({ color: colors.muted, fontSize: 14, paddingHorizontal: 16, paddingBottom: 16 })
                            .children("No specialists configured.")
                        : h.view.children(
                            ...value.agents.map((agent) =>
                              h.view
                                .key(agent.handle)
                                .style({
                                  ...rowStyle,
                                  gap: 12,
                                  borderBottomWidth: 1,
                                  borderColor: colors.border,
                                  paddingHorizontal: 16,
                                  paddingVertical: 12,
                                })
                                .children(
                                  h.view
                                    .style({
                                      width: 40,
                                      height: 40,
                                      borderRadius: 20,
                                      backgroundColor: `${agent.color}33`,
                                      alignItems: "center",
                                      justifyContent: "center",
                                    })
                                    .children(h.text.style({ fontSize: 18 }).children(agent.avatar)),
                                  h.view.style({ flex: 1, gap: 2 }).children(
                                    h.view.style({ ...rowStyle, gap: 6, flexWrap: "wrap" }).children(
                                      h.text.style({ color: colors.ink, fontSize: 15, fontWeight: "700" }).children(agent.name),
                                      PillBadge(h, kindLabel[agent.kind]),
                                      h.text
                                        .style({ color: colors.muted, fontFamily: "Menlo", fontSize: 11 })
                                        .children(
                                          agent.effectiveRuntime === "session"
                                            ? `session${agent.sessionTurns ? ` · ${agent.sessionTurns}t` : ""}`
                                            : agent.effectiveRuntime === "t3"
                                              ? "T3"
                                              : `hc ${agent.hcName}`,
                                        ),
                                    ),
                                    h.text
                                      .style({ color: colors.muted, fontSize: 12 })
                                      .children(
                                        `@${agent.handle} · ${agent.model.trim() || "default"} · ${statusText(agent)}${agent.routable ? "" : " · mention only"} · ${agent.effectiveRuntime}`,
                                      ),
                                  ),
                                  ActionButton(h, {
                                    label: "Edit",
                                    variant: "secondary",
                                    compact: true,
                                    onPress: SettingsMessage.ClickedEdit({ handle: agent.handle }),
                                  }),
                                ),
                            ),
                          ),
                    )
                  },
                }),
              ),
          ),
      })
    },
  })
  .pipe(Component.provide(Layer.mergeAll(SaveAgentCmd.layer, DeleteAgentCmd.layer, SaveSettingsCmd.layer)))
