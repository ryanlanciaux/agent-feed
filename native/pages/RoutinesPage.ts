import { Command, Component, UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { KeyboardAvoidingView, Link, RefreshControl } from "@effect/ui-native/kit"
import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"

import { FeedError } from "../../src/domain/Feed.ts"
import { GetAgents } from "../../src/queries/GetAgents.ts"
import { GetRoutines } from "../../src/queries/GetRoutines.ts"
import { postHref } from "../../src/routes.ts"
import { FeedApi } from "../../src/services/FeedApi.ts"
import { CreateRoutineRequest, RoutineScheduleKind } from "../../src/shared/schedule.ts"
import { PageHeader } from "../components/PageHeader.ts"
import { RefreshAll } from "../services/sse.ts"
import { SelectPicker } from "../ui/Picker.ts"
import {
  ActionButton,
  colors,
  ErrorNoticeView,
  inputStyle,
  LoadingRowsView,
  NoticeBanner,
  PillBadge,
  rowStyle,
} from "../ui/theme.ts"

const RoutineDraft = Schema.Struct({
  name: Schema.String,
  agentHandle: Schema.String,
  scheduleKind: RoutineScheduleKind,
  scheduleExpr: Schema.String,
  cwd: Schema.String,
  prompt: Schema.String,
})
type RoutineDraft = typeof RoutineDraft.Type

const emptyDraft = (): RoutineDraft => ({
  name: "",
  agentHandle: "dispatcher",
  scheduleKind: "interval",
  scheduleExpr: "6h",
  cwd: "",
  prompt: "",
})

const RoutinesMessage = UiSchema.TaggedEnum({
  ClickedNew: {},
  ClickedCancel: {},
  UpdatedField: { field: Schema.String, value: Schema.String },
  SubmittedCreate: {},
  ClickedToggle: { id: Schema.String, enabled: Schema.Boolean },
  ClickedRun: { id: Schema.String },
  ClickedDelete: { id: Schema.String },
  ActionDone: { notice: Schema.String },
  Failed: { reason: Schema.String },
  PullRefresh: {},
})

class CreateRoutineCmd extends Command.Service<CreateRoutineCmd>()("feed-native/CreateRoutine", {
  args: { draft: RoutineDraft },
  success: RoutinesMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi
      return ({ draft }) => {
        const body: CreateRoutineRequest = {
          name: draft.name.trim(),
          agentHandle: draft.agentHandle.trim() || "dispatcher",
          prompt: draft.prompt.trim(),
          scheduleKind: draft.scheduleKind,
          scheduleExpr: draft.scheduleExpr.trim(),
          ...(draft.cwd.trim() ? { cwd: draft.cwd.trim() } : {}),
        }
        return api.createRoutine(body).pipe(
          Effect.match({
            onSuccess: (r) => RoutinesMessage.ActionDone({ notice: `Created routine "${r.name}".` }),
            onFailure: (error: FeedError) => RoutinesMessage.Failed({ reason: error.reason }),
          }),
        )
      }
    }),
  )
}

class ToggleRoutineCmd extends Command.Service<ToggleRoutineCmd>()("feed-native/ToggleRoutine", {
  args: { id: Schema.String, enabled: Schema.Boolean },
  success: RoutinesMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi
      return ({ id, enabled }) =>
        api.patchRoutine(id, { enabled }).pipe(
          Effect.match({
            onSuccess: (r) => RoutinesMessage.ActionDone({ notice: `${r.name} ${r.enabled ? "enabled" : "paused"}.` }),
            onFailure: (error: FeedError) => RoutinesMessage.Failed({ reason: error.reason }),
          }),
        )
    }),
  )
}

class TriggerRoutineCmd extends Command.Service<TriggerRoutineCmd>()("feed-native/TriggerRoutine", {
  args: { id: Schema.String },
  success: RoutinesMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi
      return ({ id }) =>
        api.triggerRoutine(id).pipe(
          Effect.match({
            onSuccess: () => RoutinesMessage.ActionDone({ notice: "Routine triggered — watch the feed." }),
            onFailure: (error: FeedError) => RoutinesMessage.Failed({ reason: error.reason }),
          }),
        )
    }),
  )
}

class DeleteRoutineCmd extends Command.Service<DeleteRoutineCmd>()("feed-native/DeleteRoutine", {
  args: { id: Schema.String },
  success: RoutinesMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi
      return ({ id }) =>
        api.deleteRoutine(id).pipe(
          Effect.match({
            onSuccess: () => RoutinesMessage.ActionDone({ notice: "Routine deleted." }),
            onFailure: (error: FeedError) => RoutinesMessage.Failed({ reason: error.reason }),
          }),
        )
    }),
  )
}

const scheduleHint: Record<RoutineScheduleKind, string> = {
  interval: "e.g. 30m, 6h, 1d",
  cron: "5-field cron, e.g. 0 9 * * 1-5",
  git_push: "Repo name under FEED_PROJECTS_DIR",
  manual: "Runs only when triggered manually",
}

const triggerOptions = [
  { value: "interval", label: "Interval (every Nm / Nh / Nd)" },
  { value: "cron", label: "Cron (5-field)" },
  { value: "git_push", label: "Git HEAD change" },
  { value: "manual", label: "Manual only" },
]

export const RoutinesPage = Native.component({
  name: "RoutinesPage",
  props: Schema.Struct({}),
  model: Schema.Struct({
    creating: Schema.Boolean,
    draft: RoutineDraft,
    busy: Schema.Boolean,
    notice: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
  }),
  message: RoutinesMessage,
  queries: {
    routines: { query: GetRoutines, args: () => ({}) },
    agents: { query: GetAgents, args: () => ({}) },
  },
})
  .make({
    init: () => ({ creating: false, draft: emptyDraft(), busy: false, notice: null, error: null }),
    update: {
      PullRefresh: ($) => $.run(RefreshAll.make({}).pipe(Command.asNoop)),
      ClickedNew: ($) => $.evolve({ creating: true, draft: emptyDraft(), error: null, notice: null }),
      ClickedCancel: ($) => $.evolve({ creating: false, error: null }),
      UpdatedField: ($, { field, value }) => {
        if (!(field in $.model.draft)) return $.model
        return $.evolve({ draft: { ...$.model.draft, [field]: value } as RoutineDraft, error: null })
      },
      SubmittedCreate: ($) =>
        $.model.busy
          ? $.model
          : $.evolve({ busy: true, error: null, notice: null }).run(CreateRoutineCmd.make({ draft: $.model.draft })),
      ClickedToggle: ($, { id, enabled }) =>
        $.evolve({ error: null, notice: null }).run(ToggleRoutineCmd.make({ id, enabled })),
      ClickedRun: ($, { id }) => $.evolve({ error: null, notice: null }).run(TriggerRoutineCmd.make({ id })),
      ClickedDelete: ($, { id }) => $.evolve({ error: null, notice: null }).run(DeleteRoutineCmd.make({ id })),
      ActionDone: ($, { notice }) =>
        $.evolve({ creating: false, draft: emptyDraft(), busy: false, notice, error: null }),
      Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    },
    view: (h, model) => {
      const handles = AsyncResult.isSuccess(h.queries.agents)
        ? ["dispatcher", "scout", ...h.queries.agents.value.config.agents.map((a) => a.handle)]
        : ["dispatcher", "scout"]
      const uniqueHandles = [...new Set(handles)]

      return KeyboardAvoidingView(h, {
        props: { behavior: "padding" },
        view: (k) =>
          k.root(h.view.style({ flex: 1, backgroundColor: colors.bg })).children(
            PageHeader(h, {
              key: "routines-header",
              props: { title: "Routines", subtitle: "Schedules & git watchers" },
            }),
            h.scroll
              .style({ flex: 1 })
              .prop("keyboardShouldPersistTaps", "handled")
              .children(
                RefreshControl(h)
                  .refreshing(AsyncResult.isWaiting(h.queries.routines))
                  .style({ tintColor: colors.accent })
                  .on("refresh", RoutinesMessage.PullRefresh()),
                h.view
                  .style({
                    ...rowStyle,
                    justifyContent: "space-between",
                    gap: 10,
                    borderBottomWidth: 1,
                    borderColor: colors.border,
                    paddingHorizontal: 14,
                    paddingVertical: 12,
                  })
                  .children(
                    h.text
                      .style({ color: colors.muted, fontSize: 13, flex: 1 })
                      .children("Agents wake on schedule or repo changes and post digests/explainers."),
                    !model.creating
                      ? ActionButton(h, {
                          label: "New routine",
                          variant: "primary",
                          compact: true,
                          onPress: RoutinesMessage.ClickedNew(),
                        })
                      : null,
                  ),
                model.notice !== null ? NoticeBanner(h, model.notice, "accent") : null,
                model.error !== null ? ErrorNoticeView(h, "Routine action failed", model.error) : null,
                model.creating
                  ? h.view
                      .style({
                        borderBottomWidth: 1,
                        borderColor: colors.border,
                        backgroundColor: colors.surface,
                        padding: 14,
                        gap: 12,
                      })
                      .children(
                        h.view.style({ gap: 4 }).children(
                          h.text.style({ color: colors.muted, fontSize: 12, fontWeight: "600" }).children("Name"),
                          h.input
                            .key("rt-name")
                            .value(model.draft.name)
                            .placeholder("Morning repo digest")
                            .prop("placeholderTextColor", colors.muted)
                            .style(inputStyle)
                            .on("input", ({ value }) => RoutinesMessage.UpdatedField({ field: "name", value })),
                        ),
                        SelectPicker(h, {
                          key: "rt-agent",
                          props: {
                            label: "Agent",
                            title: "Select agent",
                            value: model.draft.agentHandle,
                            options: uniqueHandles.map((handle) => ({ value: handle, label: `@${handle}` })),
                          },
                          onEmit: {
                            Selected: ({ value }) => RoutinesMessage.UpdatedField({ field: "agentHandle", value }),
                          },
                        }),
                        SelectPicker(h, {
                          key: "rt-kind",
                          props: {
                            label: "Trigger",
                            title: "Trigger type",
                            value: model.draft.scheduleKind,
                            options: triggerOptions,
                          },
                          onEmit: {
                            Selected: ({ value }) => RoutinesMessage.UpdatedField({ field: "scheduleKind", value }),
                          },
                        }),
                        model.draft.scheduleKind !== "manual"
                          ? h.view.style({ gap: 4 }).children(
                              h.text
                                .style({ color: colors.muted, fontSize: 12, fontWeight: "600" })
                                .children(`Schedule (${scheduleHint[model.draft.scheduleKind]})`),
                              h.input
                                .key("rt-expr")
                                .value(model.draft.scheduleExpr)
                                .placeholder(scheduleHint[model.draft.scheduleKind])
                                .prop("placeholderTextColor", colors.muted)
                                .prop("autoCapitalize", "none")
                                .style({ ...inputStyle, fontFamily: "Menlo", fontSize: 14 })
                                .on("input", ({ value }) => RoutinesMessage.UpdatedField({ field: "scheduleExpr", value })),
                            )
                          : null,
                        h.view.style({ gap: 4 }).children(
                          h.text
                            .style({ color: colors.muted, fontSize: 12, fontWeight: "600" })
                            .children("Working folder (optional)"),
                          h.input
                            .key("rt-cwd")
                            .value(model.draft.cwd)
                            .placeholder("~/projects/my-repo")
                            .prop("placeholderTextColor", colors.muted)
                            .prop("autoCapitalize", "none")
                            .style(inputStyle)
                            .on("input", ({ value }) => RoutinesMessage.UpdatedField({ field: "cwd", value })),
                        ),
                        h.view.style({ gap: 4 }).children(
                          h.text.style({ color: colors.muted, fontSize: 12, fontWeight: "600" }).children("Instruction"),
                          h.input
                            .key("rt-prompt")
                            .value(model.draft.prompt)
                            .placeholder("Check recent commits and open TODOs, then post a concise explainer.")
                            .prop("placeholderTextColor", colors.muted)
                            .prop("multiline", true)
                            .style({ ...inputStyle, minHeight: 84 })
                            .on("input", ({ value }) => RoutinesMessage.UpdatedField({ field: "prompt", value })),
                        ),
                        h.view.style({ ...rowStyle, gap: 10 }).children(
                          ActionButton(h, {
                            label: model.busy ? "Saving…" : "Save routine",
                            variant: "primary",
                            disabled: model.busy,
                            onPress: RoutinesMessage.SubmittedCreate(),
                          }),
                          ActionButton(h, {
                            label: "Cancel",
                            variant: "secondary",
                            disabled: model.busy,
                            onPress: RoutinesMessage.ClickedCancel(),
                          }),
                        ),
                      )
                  : null,
                AsyncResult.match(h.queries.routines, {
                  onInitial: () => LoadingRowsView(h, "Loading routines…"),
                  onFailure: ({ cause }) => ErrorNoticeView(h, "Couldn't load routines.", String(cause)),
                  onSuccess: ({ value }) =>
                    value.length === 0
                      ? h.view.style({ paddingHorizontal: 24, paddingVertical: 44, alignItems: "center" }).children(
                          h.text
                            .style({ color: colors.muted, fontSize: 14, textAlign: "center" })
                            .children("No routines yet. Add one to make agents proactive."),
                        )
                      : h.view.style({ paddingBottom: 80 }).children(
                          ...value.map((r) =>
                            h.view
                              .key(r.id)
                              .style({
                                borderBottomWidth: 1,
                                borderColor: colors.border,
                                paddingHorizontal: 14,
                                paddingVertical: 14,
                                gap: 8,
                              })
                              .children(
                                h.view.style({ ...rowStyle, flexWrap: "wrap", gap: 6 }).children(
                                  h.text.style({ color: colors.ink, fontSize: 15, fontWeight: "700" }).children(r.name),
                                  PillBadge(h, `@${r.agentHandle}`, { bg: colors.accentBg, fg: colors.accent }),
                                  PillBadge(
                                    h,
                                    r.scheduleKind === "manual" ? "manual" : `${r.scheduleKind}: ${r.scheduleExpr}`,
                                    { bg: "transparent", fg: colors.muted, border: colors.border },
                                  ),
                                  r.lastStatus
                                    ? PillBadge(
                                        h,
                                        r.lastStatus,
                                        r.lastStatus === "ok"
                                          ? { bg: colors.emeraldBg, fg: colors.emeraldSoft }
                                          : r.lastStatus === "running"
                                            ? { bg: colors.accentBg, fg: colors.accent }
                                            : { bg: colors.redBg, fg: colors.redSoft },
                                      )
                                    : null,
                                ),
                                h.text
                                  .style({ color: colors.muted, fontSize: 14, lineHeight: 20 })
                                  .prop("numberOfLines", 3)
                                  .children(r.prompt),
                                h.view.style({ ...rowStyle, flexWrap: "wrap", gap: 10 }).children(
                                  r.lastRunAt
                                    ? h.text
                                        .style({ color: colors.muted, fontSize: 12 })
                                        .children(`Last: ${new Date(r.lastRunAt).toLocaleString()}`)
                                    : null,
                                  r.nextRunAt && r.enabled
                                    ? h.text
                                        .style({ color: colors.muted, fontSize: 12 })
                                        .children(`Next: ${new Date(r.nextRunAt).toLocaleString()}`)
                                    : null,
                                  r.lastPostId
                                    ? Link(h, { href: postHref(r.lastPostId) }).children(
                                        h.text
                                          .style({ color: colors.accent, fontSize: 12, fontWeight: "700" })
                                          .children("View last post →"),
                                      )
                                    : null,
                                ),
                                r.lastError
                                  ? h.text.style({ color: colors.redSoft, fontSize: 12 }).children(r.lastError)
                                  : null,
                                h.view.style({ ...rowStyle, gap: 8, paddingTop: 2 }).children(
                                  ActionButton(h, {
                                    label: "Run",
                                    variant: "secondary",
                                    compact: true,
                                    onPress: RoutinesMessage.ClickedRun({ id: r.id }),
                                  }),
                                  ActionButton(h, {
                                    label: r.enabled ? "On" : "Off",
                                    variant: r.enabled ? "primary" : "secondary",
                                    compact: true,
                                    onPress: RoutinesMessage.ClickedToggle({ id: r.id, enabled: !r.enabled }),
                                  }),
                                  ActionButton(h, {
                                    label: "Delete",
                                    variant: "danger",
                                    compact: true,
                                    onPress: RoutinesMessage.ClickedDelete({ id: r.id }),
                                  }),
                                ),
                              ),
                          ),
                        ),
                }),
              ),
          ),
      })
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(CreateRoutineCmd.layer, ToggleRoutineCmd.layer, TriggerRoutineCmd.layer, DeleteRoutineCmd.layer),
    ),
  )
