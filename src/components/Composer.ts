import { TodoCard } from "./TodoCard.ts";
import { personalList } from "../shared/blocks.ts";
import { Answer } from "../shared/activity.ts";
import { recallIntent, command } from "../shared/controls.ts";
import { postHref } from "../routes.ts";
import { WALKTHROUGH_REQUEST, wantsWalkthrough, diffRequest } from "../shared/walkthrough.ts";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html, HtmlCommand } from "@effect/ui/html";
import { Effect, Schema } from "effect";

import { Author, MAX_POST_LENGTH, Post } from "../domain/Feed.ts";
import { FeedApi } from "../services/FeedApi.ts";
import { AsyncResult } from "effect/reactivity";
import { GetMemory } from "../queries/GetMemory.ts";
import { GetRoutingConfig } from "../queries/GetAgents.ts";
import { decideConfiguredRoute } from "../shared/agents.ts";
import { Avatar } from "./Avatar.ts";

export const ComposerMessage = UiSchema.TaggedEnum({
  PickChoice: { choice: Schema.String },
  Project: { name: Schema.String },
  ToggleFind: {},
  Found: { result: Answer },
  Handoff: { handle: Schema.String },
  NextAgent: { handle: Schema.String },
  Retry: {},
  Explain: {},
  Mention: { handle: Schema.String },
  UpdatedBody: { body: Schema.String },
  RequestedPost: {},
  SucceededCreatePost: { post: Post },
  FailedCreatePost: { reason: Schema.String },
  ClickedCancel: {},
  PressedEscape: {},
});

export const ComposerEvents = UiSchema.TaggedEnum({
  Posted: { post: Post },
  SelectedProject: { name: Schema.String },
  RequestedClose: {},
});

export class CreatePost extends Command.Service<CreatePost>()("feed/CreatePost", {
  args: { body: Schema.String, parentId: Schema.NullOr(Schema.String) },
  success: ComposerMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi;
      return ({ body, parentId }) =>
        api.createPost({ body, parentId }).pipe(
          Effect.match({
            onSuccess: (post) => ComposerMessage.SucceededCreatePost({ post }),
            onFailure: (error) => ComposerMessage.FailedCreatePost({ reason: error.reason }),
          }),
        );
    }),
  );
}

class FindWork extends Command.Service<FindWork>()("feed/FindWork", {
  args: { query: Schema.String, project: Schema.String, context: Schema.String },
  success: ComposerMessage, mode: "queue",
}) {
  static readonly layer = this.toLayer(Effect.gen(function* () {
    const api = yield* FeedApi;
    return args => api.ask(args.query, args.project, args.context).pipe(Effect.match({
      onSuccess: result => ComposerMessage.Found({ result }),
      onFailure: e => ComposerMessage.FailedCreatePost({ reason: e.reason }),
    }));
  }));
}

export function selectedProject(name?: string) {
  try {
    if (name !== undefined) sessionStorage.setItem("feed.project", name);
    return sessionStorage.getItem("feed.project") ?? "";
  } catch { return name ?? ""; }
}

export const ComposerProps = Schema.Struct({
  parentId: Schema.NullOr(Schema.String),
  placeholder: Schema.String,
  choices: Schema.optionalKey(Schema.Array(Schema.String)),
  suggestion: Schema.optionalKey(Schema.String),
  retry: Schema.optionalKey(Schema.Boolean),
  submitLabel: Schema.String,
  user: Schema.NullOr(Author),
  variant: Schema.Literals(["main", "inline"]),
  autoFocus: Schema.Boolean,
});
export type ComposerProps = typeof ComposerProps.Type;

const ComposerModel = Schema.Struct({
  body: Schema.String,
  project: Schema.String,
  drafts: Schema.Record(Schema.String, Schema.String),
  search: Schema.NullOr(Schema.Boolean),
  answer: Schema.NullOr(Answer),
  posting: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});

const BodyField = Html.ref("ComposerBody", "textarea");

const canPost = (body: string): boolean => body.trim() !== "" && body.length <= MAX_POST_LENGTH;

// Counter ring like X's: fills toward the limit, warns in the last 10%.
const Counter = <M>(h: Html.H<M>, length: number) => {
  const remaining = MAX_POST_LENGTH - length;
  const ratio = Math.min(1, length / MAX_POST_LENGTH);
  const r = 9;
  const circumference = 2 * Math.PI * r;
  const tone = remaining < 0 ? "#f4212e" : remaining <= MAX_POST_LENGTH * 0.1 ? "#ffd400" : "#1d9bf0";
  return h.div.class("flex items-center gap-2").children(
    remaining <= MAX_POST_LENGTH * 0.1 &&
      h.span.class("text-[13px] tabular-nums", remaining < 0 ? "text-[#f4212e]" : "text-muted-foreground").children(String(remaining)),
    h.svg.class("size-5 -rotate-90").attrs({ viewBox: "0 0 24 24", role: "img", "aria-label": `${length} of ${MAX_POST_LENGTH} characters` }).children(
      h.circle.attrs({ cx: "12", cy: "12", r: String(r), fill: "none", stroke: "#2f3336", "stroke-width": "2" }),
      h.circle.attrs({
        cx: "12",
        cy: "12",
        r: String(r),
        fill: "none",
        stroke: tone,
        "stroke-width": "2",
        "stroke-dasharray": `${circumference * ratio} ${circumference}`,
      }),
    ),
  );
};

export const ComposerNoDeps = Html.component({
  name: "Composer",
  props: ComposerProps,
  model: ComposerModel,
  queries: { memory: { query: GetMemory, args: () => ({}) }, roster: { query: GetRoutingConfig, args: () => ({}) } },
  message: ComposerMessage,
  events: ComposerEvents,
}).make({
  init: ($) => {
    const model = { body: "", posting: false, error: null, search: null, answer: null, project: $.props.parentId ? "" : selectedProject(), drafts: {} };
    return $.props.autoFocus ? $.set(model).run(HtmlCommand.focus(BodyField, () => undefined).pipe(Command.asNoop)) : model;
  },
  update: {
    Project: ($, { name }) => {
      const movingDraft = !$.model.project && !Object.hasOwn($.model.drafts, name);
      const drafts = { ...$.model.drafts, [$.model.project]: movingDraft ? "" : $.model.body };
      return $.evolve({ project: selectedProject(name), drafts, body: movingDraft ? $.model.body : Object.hasOwn(drafts, name) ? drafts[name]! : "",
        answer: null, search: null, error: null }).emit(ComposerEvents.SelectedProject({ name })).run(HtmlCommand.focus(BodyField, () => undefined).pipe(Command.asNoop));
    },
    Found: ($, { result }) => $.evolve({ answer: result, posting: false }),
    ToggleFind: $ => $.evolve({ search: !($.model.search ?? recallIntent($.model.body)), answer: null, error: null }),
    NextAgent: ($, { handle }) => $.evolve({ body: $.model.body.trimEnd() + ` then @${handle} ` })
      .run(HtmlCommand.focus(BodyField, () => undefined).pipe(Command.asNoop)),
    Handoff: ($, { handle }) => $.evolve({ body: `/handoff @${handle} `, search: false, answer: null })
      .run(HtmlCommand.focus(BodyField, () => undefined).pipe(Command.asNoop)),
    PickChoice: ($, { choice }) => $.evolve({ body: choice, search: false, answer: null, error: null })
      .run(HtmlCommand.focus(BodyField, () => undefined).pipe(Command.asNoop)),
    Explain: $ => $.evolve({ body: WALKTHROUGH_REQUEST })
      .run(HtmlCommand.focus(BodyField, () => undefined).pipe(Command.asNoop)),
    Retry: $ => $.evolve({ body: "Please retry the failed task from this thread. " })
      .run(HtmlCommand.focus(BodyField, () => undefined).pipe(Command.asNoop)),
    Mention: ($, { handle }) => $.evolve({ body: $.model.body.replace(/@[a-z0-9_-]*$/i, `@${handle} `) })
      .run(HtmlCommand.focus(BodyField, () => undefined).pipe(Command.asNoop)),
    UpdatedBody: ($, { body }) => $.evolve({ body, error: null, answer: null, ...(!body ? { search: null } : {}) }),
    RequestedPost: $ => {
      const { project, body, posting, search } = $.model;
      if (posting || !canPost(body)) return $.model;
      const selected = AsyncResult.isSuccess($.queries.memory) ? $.queries.memory.value.catalog.find(p => p.name === project) : null;
      if (project && !selected) return $.evolve({ error: "Choose an available project or clear the selection." });
      if (search ?? recallIntent(body)) return $.evolve({ posting: true, answer: null, error: null }).run(FindWork.make({
        query: body.trim(), project: selected?.id ?? "", context: $.props.parentId ?? "",
      }));
      const text = (project ? `[${project}] ` : "") + body.trim();
      if (!canPost(text)) return $.evolve({ error: "Shorten your post to fit the project name." });
      return $.evolve({ posting: true, error: null }).run(CreatePost.make({ body: text, parentId: $.props.parentId }));
    },
    SucceededCreatePost: ($, { post }) => $.evolve({ body: "", posting: false, search: null, answer: null }).emit(ComposerEvents.Posted({ post })),
    FailedCreatePost: ($, { reason }) => $.evolve({ posting: false, error: reason }),
    ClickedCancel: ($) => $.emit(ComposerEvents.RequestedClose()),
    PressedEscape: ($) => ($.model.body === "" ? $.emit(ComposerEvents.RequestedClose()) : $.model),
  },
  view: (h, model) => {
    const { props } = h;
    const inline = props.variant === "inline";
    const config = AsyncResult.isSuccess(h.queries.roster) ? h.queries.roster.value : null;
    const projects = props.parentId === null && AsyncResult.isSuccess(h.queries.memory) ? h.queries.memory.value.catalog : [];
    const find = model.search ?? recallIntent(model.body);
    const handoff = command(model.body);
    const proposal = props.suggestion?.match(/^Hand off to @([a-z0-9_-]+)\b/i)?.[1];
    const targets = config?.agents.filter(a => a.enabled) ?? [];
    const prefix = model.body.match(/(?:^|\s)@([a-z0-9_-]*)$/i)?.[1]?.toLowerCase();
    const matches = prefix === undefined ? [] : config?.agents.filter(a => a.enabled && a.handle.startsWith(prefix)).slice(0, 6) ?? [];
    const route = config && props.parentId === null ? decideConfiguredRoute({
      config, body: model.body, parent: null, liveHandles: new Set(),
    }) : null;
    const dispatcher = config?.dispatcher?.model === "gpt-6.3-astra" ? "GPT-6.3-Astra" : "@dispatcher";
    const destination = route?.kind === "mention" ? `@${route.agent.handle}` :
      route?.kind === "plan" ? route.steps.map(s => `@${s.handle}`).join(" → ") : dispatcher;
    const nextAgents = targets.filter(a => !destination.split(" → ").includes("@" + a.handle));
    const list = !find && personalList(model.body);
    const numbered = props.choices && !props.choices.length
      ? (props.suggestion ?? "").split("\n").filter(line => /^\s*(?:[a-h]|[1-8])[.)]\s+.{1,150}$/i.test(line)) : [];
    const choices = numbered.length >= 2 && numbered.length <= 8 ? numbered : props.choices;
    const diff = diffRequest(model.body);
    return h.div(h.form
      .class("flex gap-3", inline ? "px-0 py-2" : "border-b border-border px-4 pt-3 pb-2")
      .attr("aria-label", props.parentId === null ? "Compose post" : "Compose reply")
      .on("submit", ComposerMessage.RequestedPost())
      .children(
        props.user !== null && h.div.class("shrink-0 pt-1").children(Avatar(h, props.user, inline ? "sm" : "md")),
        h.div.class("min-w-0 flex-1").children(
          choices && h.div.class("mb-2 space-y-2").children(
            h.p.class("text-xs font-semibold text-amber-300").children(choices.length ? "Choose an answer or write your own" : "Waiting for your answer"),
            h.div.class("flex flex-wrap gap-1.5").children(choices.map((choice, i) =>
              h.button.key(String(i)).class("rounded-xl border border-border px-3 py-2 text-left text-sm font-medium wrap-anywhere hover:border-accent",
                model.body === choice && "border-accent bg-accent/15 text-accent")
                .attrs({ type: "button", "aria-pressed": model.body === choice ? "true" : "false" })
                .disabled(model.posting || (!!model.body && !choices.includes(model.body)))
                .on("click", ComposerMessage.PickChoice({ choice })).children(choice)))),
          h.textarea
            .ref(BodyField)
            .class(
              "field-sizing-content block w-full resize-none bg-transparent placeholder:text-muted-foreground focus:outline-none",
              inline ? "min-h-[2.5rem] py-1.5 text-[15px] leading-5" : "min-h-[3.5rem] py-2 text-xl leading-7",
            )
            .attrs({ placeholder: props.placeholder, rows: inline ? "1" : "2", "aria-label": props.placeholder, maxlength: String(MAX_POST_LENGTH * 2) })
            .value(model.body)
            .disabled(model.posting)
            .on("input", ({ value }) => ComposerMessage.UpdatedBody({ body: value }))
            .on(
              "keydown",
              ({ ctrl, meta, key }) =>
                (ctrl || meta) && key === "Enter"
                  ? ComposerMessage.RequestedPost()
                  : key === "Escape" && inline
                    ? ComposerMessage.PressedEscape()
                    : undefined,
              { preventDefault: true },
            ),
          matches.length > 0 && h.div.class("rounded-xl border border-border py-1").children(matches.map(agent =>
            h.button.key(agent.handle).class("block w-full px-3 py-2 text-left text-sm hover:bg-hover")
              .attr("type", "button").disabled(model.posting).on("click", ComposerMessage.Mention({ handle: agent.handle }))
              .children(h.span.class("font-bold text-accent").children(`@${agent.handle}`),
                h.span.class("block truncate text-xs text-muted-foreground").children(agent.role || agent.name)))),
          model.error !== null && h.p.class("mt-1 text-[13px] text-[#f4212e]").attr("role", "alert").children(model.error),
          props.parentId && !choices && !model.body && !props.retry &&
            h.button.class("mr-3 text-[13px] font-semibold text-accent hover:underline")
              .attr("type", "button").on("click", ComposerMessage.Explain()).children(WALKTHROUGH_REQUEST),
          props.parentId && !choices && !model.body && targets.length > 0 &&
            h.select.class("max-w-full rounded-lg bg-hover p-1 text-xs").attr("aria-label", "Hand off to agent")
              .prop("value", "").on("change", ({ value }) => value ? ComposerMessage.Handoff({ handle: value }) : undefined)
              .children(h.option.attr("value", "").children("Hand off…"),
                targets.map(a => h.option.key(a.handle).attr("value", a.handle).children(`@${a.handle}`))),
          proposal && !model.body && targets.some(a => a.handle === proposal) &&
            h.button.class("ml-2 text-sm font-bold text-accent").attr("type", "button")
              .on("click", ComposerMessage.Handoff({ handle: proposal })).children(`Accept @${proposal}`),
          handoff?.action === "handoff" && h.p.class("text-xs text-accent").children(`Send thread context to @${handoff.handle}. Add directions above.`),
          find && h.p.class("text-xs text-accent").children("Search saved work · nothing gets posted"),
          model.answer && !model.answer.todoIds && h.div.class("my-2 space-y-2 rounded-xl border border-border p-3 text-sm").attr("aria-live", "polite").children(
            h.div.class("text-xs text-muted-foreground").children(model.answer.scope),
            model.answer.summary && h.p.class("whitespace-pre-wrap wrap-anywhere").children(model.answer.summary.text),
            !model.answer.matches.length && h.p.children("No matches. Try a different project or a few distinctive words."),
            model.answer.matches.map((m, i) => h.a.key(m.id).class("block rounded-lg p-2 hover:bg-hover")
              .attr("href", postHref(m.id)).children(
                h.span.class("block truncate font-semibold text-accent").children(model.answer?.summary?.sources.includes(i + 1) ? "Source · " : "", m.title),
                h.span.class("line-clamp-2 wrap-anywhere").children(m.excerpt),
                h.span.class("text-xs text-muted-foreground").children(`@${m.handle} · ${new Date(m.date).toLocaleDateString()}`)))),
          list && h.p.class("text-xs font-semibold text-accent").children("Personal list · no tasks will run"),
          !list && !find && !handoff && model.body && route && !wantsWalkthrough(model.body) &&
            h.div.class("flex flex-wrap items-center gap-2 text-xs text-muted-foreground").children(
              h.span.class("truncate").children(`To ${destination}`),
              (route.kind === "mention" || route.kind === "plan") && nextAgents.length > 0 &&
                h.select.class("rounded-lg bg-hover p-1 text-accent").attr("aria-label", "Add next agent")
                  .prop("value", "").disabled(model.posting)
                  .on("change", ({ value }) => value ? ComposerMessage.NextAgent({ handle: value }) : undefined)
                  .children(h.option.attr("value", "").children("Then…"),
                    nextAgents.map(a => h.option.key(a.handle).attr("value", a.handle).children(`@${a.handle}`)))),
          !find && wantsWalkthrough(model.body) && h.p.class("text-[13px] text-accent").children(diff === "combined" ? "Annotated diff + diagram · read-only" : diff ? "Annotated diff · read-only" : "Diagram walkthrough · read-only"),
          h.div.class("mt-2 flex flex-wrap items-center justify-end gap-2", !inline && "border-t border-border pt-3").children(
            props.retry && !model.body && h.button.class("mr-auto text-sm font-bold text-accent")
              .attr("type", "button").on("click", ComposerMessage.Retry()).children("Draft retry"),
            model.body && !handoff && h.button.class("mr-auto text-xs text-accent").attr("type", "button")
              .disabled(model.posting).on("click", ComposerMessage.ToggleFind()).children(find ? "Post instead" : "Find instead"),
            !model.body && !inline && !props.retry && !props.parentId && h.span.class("mr-auto truncate text-[13px] text-muted-foreground").children(
              route ? `To ${destination}` : "⌘/Ctrl + Enter to post"),
            (projects.length > 0 || model.project) && h.select.class("max-w-[30%] truncate rounded-lg bg-hover p-1 text-xs text-muted-foreground")
              .attr("aria-label", "Add project to post").prop("value", model.project).disabled(model.posting)
              .on("change", ({ value }) => ComposerMessage.Project({ name: value })).children(
                h.option.attr("value", "").children("All projects"),
                model.project && !projects.some(p => p.name === model.project) && h.option.attr("value", model.project).children(model.project),
                projects.map(p => h.option.key(p.id).attr("value", p.name).children(p.name))),
            model.body.length > 0 && Counter(h, model.body.length),
            inline && !choices &&
              h.button
                .class("rounded-full px-3 py-1.5 text-sm font-bold text-foreground transition-colors hover:bg-white/10")
                .attrs({ type: "button" })
                .on("click", ComposerMessage.ClickedCancel())
                .children("Cancel"),
            h.button
              .class(
                "rounded-full bg-accent font-bold text-white transition-colors hover:bg-accent-hover disabled:cursor-default disabled:opacity-50 disabled:hover:bg-accent",
                inline ? "px-4 py-1.5 text-sm" : "px-5 py-2 text-[15px]",
              )
              .attr("type", "submit")
              .disabled(!canPost(model.body) || model.posting)
              .children(model.posting ? find ? "Finding…" : "Posting…" : find ? "Find" : list ? "Save list" : handoff?.action === "handoff" ? "Hand off" : props.submitLabel),
          ),
        ),
      ),
      model.answer?.todoIds && h.div.class("space-y-2 border-b border-border px-4 py-3").children(
        h.span.class("text-sm text-muted-foreground").children(model.answer.todoIds.length ? model.answer.scope : "No matching lists."),
        model.answer.todoIds.map(id => TodoCard(h, { key: id, props: { id } }))),
    );
  },
});

export const Composer = ComposerNoDeps.pipe(Component.provide(FindWork.layer), Component.provide(CreatePost.layer), Component.provide(GetRoutingConfig.layer), Component.provide(GetMemory.layer));
