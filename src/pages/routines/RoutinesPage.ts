import { Command, Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import { ErrorNotice, LoadingRows, PageHeader } from "../../components/PageHeader.ts";
import { FeedError } from "../../domain/Feed.ts";
import { GetAgents } from "../../queries/GetAgents.ts";
import { GetRoutines } from "../../queries/GetRoutines.ts";
import { postHref } from "../../routes.ts";
import { FeedApi } from "../../services/FeedApi.ts";
import { CreateRoutineRequest, Routine, RoutineScheduleKind } from "../../shared/schedule.ts";

const RoutineDraft = Schema.Struct({
  name: Schema.String,
  agentHandle: Schema.String,
  scheduleKind: RoutineScheduleKind,
  scheduleExpr: Schema.String,
  cwd: Schema.String,
  prompt: Schema.String,
});
type RoutineDraft = typeof RoutineDraft.Type;

const emptyDraft = (): RoutineDraft => ({
  name: "",
  agentHandle: "dispatcher",
  scheduleKind: "interval",
  scheduleExpr: "6h",
  cwd: "",
  prompt: "",
});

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
});
type RoutinesMsg = typeof RoutinesMessage.Type;

class CreateRoutineCmd extends Command.Service<CreateRoutineCmd>()("feed/CreateRoutine", {
  args: { draft: RoutineDraft },
  success: RoutinesMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      return ({ draft }) => {
        const body: CreateRoutineRequest = {
          name: draft.name.trim(),
          agentHandle: draft.agentHandle.trim() || "dispatcher",
          prompt: draft.prompt.trim(),
          scheduleKind: draft.scheduleKind,
          scheduleExpr: draft.scheduleExpr.trim(),
          ...(draft.cwd.trim() ? { cwd: draft.cwd.trim() } : {}),
        };
        return api.createRoutine(body).pipe(
          Effect.match({
            onSuccess: (r) => RoutinesMessage.ActionDone({ notice: `Created routine "${r.name}".` }),
            onFailure: (error: FeedError) => RoutinesMessage.Failed({ reason: error.reason }),
          }),
        );
      };
    }),
  );
}

class ToggleRoutineCmd extends Command.Service<ToggleRoutineCmd>()("feed/ToggleRoutine", {
  args: { id: Schema.String, enabled: Schema.Boolean },
  success: RoutinesMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      return ({ id, enabled }) =>
        api.patchRoutine(id, { enabled }).pipe(
          Effect.match({
            onSuccess: (r) => RoutinesMessage.ActionDone({ notice: `${r.name} ${r.enabled ? "enabled" : "paused"}.` }),
            onFailure: (error: FeedError) => RoutinesMessage.Failed({ reason: error.reason }),
          }),
        );
    }),
  );
}

class TriggerRoutineCmd extends Command.Service<TriggerRoutineCmd>()("feed/TriggerRoutine", {
  args: { id: Schema.String },
  success: RoutinesMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      return ({ id }) =>
        api.triggerRoutine(id).pipe(
          Effect.match({
            onSuccess: () => RoutinesMessage.ActionDone({ notice: "Routine triggered — watch the feed." }),
            onFailure: (error: FeedError) => RoutinesMessage.Failed({ reason: error.reason }),
          }),
        );
    }),
  );
}

class DeleteRoutineCmd extends Command.Service<DeleteRoutineCmd>()("feed/DeleteRoutine", {
  args: { id: Schema.String },
  success: RoutinesMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      return ({ id }) =>
        api.deleteRoutine(id).pipe(
          Effect.match({
            onSuccess: () => RoutinesMessage.ActionDone({ notice: "Routine deleted." }),
            onFailure: (error: FeedError) => RoutinesMessage.Failed({ reason: error.reason }),
          }),
        );
    }),
  );
}

const scheduleHint: Record<RoutineScheduleKind, string> = {
  interval: "e.g. 30m, 6h, 1d",
  cron: "5-field cron, e.g. 0 9 * * 1-5 (9am weekdays)",
  git_push: "Repo name under FEED_PROJECTS_DIR (fires when HEAD moves)",
  manual: "Runs only when triggered manually",
};

const RoutineRow = (h: Html.H<RoutinesMsg>, r: Routine) =>
  h.li.key(r.id).class("border-b border-border px-4 py-3.5").attr("data-routine-id", r.id).children(
    h.div.class("flex items-start justify-between gap-3").children(
      h.div.class("min-w-0 flex-1").children(
        h.div.class("flex flex-wrap items-center gap-2").children(
          h.span.class("font-bold text-foreground").children(r.name),
          h.span.class("rounded-full bg-white/10 px-2 py-0.5 font-mono text-[11px] text-accent").children(`@${r.agentHandle}`),
          h.span.class("rounded-full border border-border px-2 py-0.5 font-mono text-[11px] text-muted-foreground").children(
            r.scheduleKind === "manual" ? "manual" : `${r.scheduleKind}: ${r.scheduleExpr}`,
          ),
          r.lastStatus &&
            h.span
              .class(
                "rounded-full px-2 py-0.5 text-[11px] font-semibold",
                r.lastStatus === "ok"
                  ? "bg-[#00ba7c]/20 text-[#66e6b8]"
                  : r.lastStatus === "running"
                    ? "bg-accent/20 text-accent"
                    : "bg-[#f4212e]/20 text-[#ff8890]",
              )
              .children(r.lastStatus),
        ),
        h.p.class("mt-1.5 line-clamp-2 text-[14px] leading-5 text-muted-foreground").children(r.prompt),
        h.div.class("mt-2 flex flex-wrap items-center gap-3 text-[12px] text-muted-foreground").children(
          r.lastRunAt && h.span.children(`Last run: ${new Date(r.lastRunAt).toLocaleString()}`),
          r.nextRunAt && r.enabled && h.span.children(`Next: ${new Date(r.nextRunAt).toLocaleString()}`),
          r.lastPostId &&
            h.a.class("font-semibold text-accent hover:underline").attr("href", postHref(r.lastPostId)).children("View last post"),
          r.lastError && h.span.class("text-[#f4212e]").children(r.lastError),
        ),
      ),
      h.div.class("flex shrink-0 items-center gap-1.5").children(
        h.button
          .class("rounded-full border border-border px-3 py-1 text-[13px] font-semibold hover:bg-white/10")
          .attrs({ type: "button" })
          .on("click", RoutinesMessage.ClickedRun({ id: r.id }))
          .children("Run"),
        h.button
          .class(
            "rounded-full border border-border px-3 py-1 text-[13px] font-semibold hover:bg-white/10",
            r.enabled ? "text-[#00ba7c]" : "text-muted-foreground",
          )
          .attrs({ type: "button" })
          .on("click", RoutinesMessage.ClickedToggle({ id: r.id, enabled: !r.enabled }))
          .children(r.enabled ? "On" : "Off"),
        h.button
          .class("rounded-full px-2.5 py-1 text-[13px] text-[#f4212e] hover:bg-white/10")
          .attrs({ type: "button", "aria-label": `Delete ${r.name}` })
          .on("click", RoutinesMessage.ClickedDelete({ id: r.id }))
          .children("×"),
      ),
    ),
  );

export const RoutinesPageNoDeps = Html.component({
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
}).make({
  init: () => ({ creating: false, draft: emptyDraft(), busy: false, notice: null, error: null }),
  update: {
    ClickedNew: ($) => $.evolve({ creating: true, draft: emptyDraft(), error: null, notice: null }),
    ClickedCancel: ($) => $.evolve({ creating: false, error: null }),
    UpdatedField: ($, { field, value }) => {
      if (!(field in $.model.draft)) return $.model;
      return $.evolve({ draft: { ...$.model.draft, [field]: value } as RoutineDraft, error: null });
    },
    SubmittedCreate: ($) =>
      $.model.busy ? $.model : $.evolve({ busy: true, error: null, notice: null }).run(CreateRoutineCmd.make({ draft: $.model.draft })),
    ClickedToggle: ($, { id, enabled }) =>
      $.evolve({ error: null, notice: null }).run(ToggleRoutineCmd.make({ id, enabled })),
    ClickedRun: ($, { id }) =>
      $.evolve({ error: null, notice: null }).run(TriggerRoutineCmd.make({ id })),
    ClickedDelete: ($, { id }) =>
      $.evolve({ error: null, notice: null }).run(DeleteRoutineCmd.make({ id })),
    ActionDone: ($, { notice }) => $.evolve({ creating: false, draft: emptyDraft(), busy: false, notice, error: null }),
    Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
  },
  head: () => [Head.title("Routines")],
  view: (h, model) => {
    const handles = AsyncResult.isSuccess(h.queries.agents)
      ? ["dispatcher", "scout", ...h.queries.agents.value.config.agents.map((a) => a.handle)]
      : ["dispatcher", "scout"];
    const uniqueHandles = [...new Set(handles)];

    return h.div.class("min-h-full").children(
      PageHeader(h, { title: "Routines", subtitle: "Always-on schedules and git watchers that post to the feed." }),
      h.div.class("flex items-center justify-between border-b border-border px-4 py-3").children(
        h.p.class("text-[13px] text-muted-foreground").children("Agents wake on schedule or repo changes and post digests/explainers."),
        !model.creating &&
          h.button
            .class("shrink-0 rounded-full bg-accent px-4 py-1.5 text-[14px] font-bold text-white hover:bg-accent-hover")
            .attrs({ type: "button" })
            .on("click", RoutinesMessage.ClickedNew())
            .children("New routine"),
      ),
      model.notice !== null &&
        h.p.class("border-b border-border bg-accent/10 px-4 py-2 text-[13px] text-accent").attr("role", "status").children(model.notice),
      model.error !== null && ErrorNotice(h, "Routine action failed", model.error),
      model.creating &&
        h.form
          .class("space-y-3 border-b border-border bg-[#16181c]/40 px-4 py-4")
          .on("submit", RoutinesMessage.SubmittedCreate())
          .children(
            h.label.class("block space-y-1").children(
              h.span.class("text-[13px] font-semibold text-muted-foreground").children("Name"),
              h.input
                .class("w-full rounded-xl border border-border bg-transparent px-3 py-2 text-[15px] outline-none focus:border-accent")
                .attrs({ name: "name", placeholder: "Morning repo digest" })
                .prop("value", model.draft.name)
                .on("input", ({ value }) => RoutinesMessage.UpdatedField({ field: "name", value })),
            ),
            h.div.class("grid grid-cols-1 gap-3 sm:grid-cols-2").children(
              h.label.class("block space-y-1").children(
                h.span.class("text-[13px] font-semibold text-muted-foreground").children("Agent"),
                h.select
                  .class("w-full rounded-xl border border-border bg-black px-3 py-2 text-[15px] outline-none focus:border-accent")
                  .attr("name", "agentHandle")
                  .prop("value", model.draft.agentHandle)
                  .on("change", ({ value }) => RoutinesMessage.UpdatedField({ field: "agentHandle", value }))
                  .children(uniqueHandles.map((handle) => h.option.key(handle).attr("value", handle).children(`@${handle}`))),
              ),
              h.label.class("block space-y-1").children(
                h.span.class("text-[13px] font-semibold text-muted-foreground").children("Trigger"),
                h.select
                  .class("w-full rounded-xl border border-border bg-black px-3 py-2 text-[15px] outline-none focus:border-accent")
                  .attr("name", "scheduleKind")
                  .prop("value", model.draft.scheduleKind)
                  .on("change", ({ value }) => RoutinesMessage.UpdatedField({ field: "scheduleKind", value }))
                  .children(
                    h.option.attr("value", "interval").children("Interval (every Nm / Nh / Nd)"),
                    h.option.attr("value", "cron").children("Cron (5-field)"),
                    h.option.attr("value", "git_push").children("Git HEAD change"),
                    h.option.attr("value", "manual").children("Manual only"),
                  ),
              ),
            ),
            model.draft.scheduleKind !== "manual" &&
              h.label.class("block space-y-1").children(
                h.span.class("text-[13px] font-semibold text-muted-foreground").children(`Schedule (${scheduleHint[model.draft.scheduleKind]})`),
                h.input
                  .class("w-full rounded-xl border border-border bg-transparent px-3 py-2 font-mono text-[14px] outline-none focus:border-accent")
                  .attrs({ name: "scheduleExpr", placeholder: scheduleHint[model.draft.scheduleKind] })
                  .prop("value", model.draft.scheduleExpr)
                  .on("input", ({ value }) => RoutinesMessage.UpdatedField({ field: "scheduleExpr", value })),
              ),
            h.label.class("block space-y-1").children(
              h.span.class("text-[13px] font-semibold text-muted-foreground").children("Working folder (optional, under FEED_PROJECTS_DIR)"),
              h.input
                .class("w-full rounded-xl border border-border bg-transparent px-3 py-2 text-[14px] outline-none focus:border-accent")
                .attrs({ name: "cwd", placeholder: "~/projects/my-repo" })
                .prop("value", model.draft.cwd)
                .on("input", ({ value }) => RoutinesMessage.UpdatedField({ field: "cwd", value })),
            ),
            h.label.class("block space-y-1").children(
              h.span.class("text-[13px] font-semibold text-muted-foreground").children("Instruction"),
              h.textarea
                .class("min-h-24 w-full rounded-xl border border-border bg-transparent px-3 py-2 text-[15px] outline-none focus:border-accent")
                .attrs({ name: "prompt", rows: "4", placeholder: "Check recent commits and open TODOs, then post a concise explainer." })
                .prop("value", model.draft.prompt)
                .on("input", ({ value }) => RoutinesMessage.UpdatedField({ field: "prompt", value })),
            ),
            h.div.class("flex items-center gap-3 pt-1").children(
              h.button
                .class("rounded-full bg-accent px-5 py-2 text-[14px] font-bold text-white hover:bg-accent-hover disabled:opacity-50")
                .attrs({ type: "submit", ...(model.busy ? { disabled: "true" } : {}) })
                .children(model.busy ? "Saving…" : "Save routine"),
              h.button
                .class("rounded-full px-4 py-2 text-[14px] font-semibold hover:bg-white/10")
                .attrs({ type: "button" })
                .on("click", RoutinesMessage.ClickedCancel())
                .children("Cancel"),
            ),
          ),
      AsyncResult.match(h.queries.routines, {
        onInitial: () => LoadingRows(h, 3),
        onFailure: ({ cause }) => ErrorNotice(h, "Couldn't load routines.", String(cause)),
        onSuccess: ({ value }) =>
          value.length === 0
            ? h.p.class("px-8 py-12 text-center text-muted-foreground").children("No routines yet. Add one to make agents proactive.")
            : h.ul.children(value.map((r) => RoutineRow(h, r))),
      }),
    );
  },
});

export const RoutinesPage = RoutinesPageNoDeps.pipe(
  Component.provide(Layer.mergeAll(CreateRoutineCmd.layer, ToggleRoutineCmd.layer, TriggerRoutineCmd.layer, DeleteRoutineCmd.layer)),
);
