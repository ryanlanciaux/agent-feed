import { Command, Component, UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { Link, Pressable } from "@effect/ui-native/kit"
import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"

import { Author, MAX_POST_LENGTH, Post } from "../../src/domain/Feed.ts"
import { GetRoutingConfig } from "../../src/queries/GetAgents.ts"
import { GetMemory } from "../../src/queries/GetMemory.ts"
import { postHref } from "../../src/routes.ts"
import { FeedApi } from "../../src/services/FeedApi.ts"
import { Answer } from "../../src/shared/activity.ts"
import { decideConfiguredRoute } from "../../src/shared/agents.ts"
import { personalList } from "../../src/shared/blocks.ts"
import { command, recallIntent } from "../../src/shared/controls.ts"
import { diffRequest, WALKTHROUGH_REQUEST, wantsWalkthrough } from "../../src/shared/walkthrough.ts"
import { selectedProject } from "../services/config.ts"
import { SelectPicker } from "../ui/Picker.ts"
import { ActionButton, AvatarView, colors, inputStyle, rowStyle } from "../ui/theme.ts"
import { TodoCard } from "./TodoCard.ts"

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
})

export const ComposerEvents = UiSchema.TaggedEnum({
  Posted: { post: Post },
  SelectedProject: { name: Schema.String },
  RequestedClose: {},
})

class CreatePostCmd extends Command.Service<CreatePostCmd>()("feed-native/CreatePost", {
  args: { body: Schema.String, parentId: Schema.NullOr(Schema.String) },
  success: ComposerMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi
      return ({ body, parentId }) =>
        api.createPost({ body, parentId }).pipe(
          Effect.match({
            onSuccess: (post) => ComposerMessage.SucceededCreatePost({ post }),
            onFailure: (error) => ComposerMessage.FailedCreatePost({ reason: error.reason }),
          }),
        )
    }),
  )
}

class FindWorkCmd extends Command.Service<FindWorkCmd>()("feed-native/FindWork", {
  args: { query: Schema.String, project: Schema.String, context: Schema.String },
  success: ComposerMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* FeedApi
      return (args) =>
        api.ask(args.query, args.project, args.context).pipe(
          Effect.match({
            onSuccess: (result) => ComposerMessage.Found({ result }),
            onFailure: (e) => ComposerMessage.FailedCreatePost({ reason: e.reason }),
          }),
        )
    }),
  )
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
})
export type ComposerProps = typeof ComposerProps.Type

const ComposerModel = Schema.Struct({
  body: Schema.String,
  project: Schema.String,
  drafts: Schema.Record(Schema.String, Schema.String),
  search: Schema.NullOr(Schema.Boolean),
  answer: Schema.NullOr(Answer),
  posting: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
})

const canPost = (body: string): boolean => body.trim() !== "" && body.length <= MAX_POST_LENGTH

export const ComposerNoDeps = Native.component({
  name: "Composer",
  props: ComposerProps,
  model: ComposerModel,
  queries: {
    memory: { query: GetMemory, args: () => ({}) },
    roster: { query: GetRoutingConfig, args: () => ({}) },
  },
  message: ComposerMessage,
  events: ComposerEvents,
}).make({
  init: ($) => ({
    body: "",
    posting: false,
    error: null,
    search: null,
    answer: null,
    project: $.props.parentId ? "" : selectedProject(),
    drafts: {},
  }),
  update: {
    Project: ($, { name }) => {
      const movingDraft = !$.model.project && !Object.hasOwn($.model.drafts, name)
      const drafts = { ...$.model.drafts, [$.model.project]: movingDraft ? "" : $.model.body }
      return $.evolve({
        project: selectedProject(name),
        drafts,
        body: movingDraft ? $.model.body : Object.hasOwn(drafts, name) ? drafts[name]! : "",
        answer: null,
        search: null,
        error: null,
      }).emit(ComposerEvents.SelectedProject({ name }))
    },
    Found: ($, { result }) => $.evolve({ answer: result, posting: false }),
    ToggleFind: ($) => $.evolve({ search: !($.model.search ?? recallIntent($.model.body)), answer: null, error: null }),
    NextAgent: ($, { handle }) => $.evolve({ body: $.model.body.trimEnd() + ` then @${handle} ` }),
    Handoff: ($, { handle }) => $.evolve({ body: `/handoff @${handle} `, search: false, answer: null }),
    PickChoice: ($, { choice }) => $.evolve({ body: choice, search: false, answer: null, error: null }),
    Explain: ($) => $.evolve({ body: WALKTHROUGH_REQUEST }),
    Retry: ($) => $.evolve({ body: "Please retry the failed task from this thread. " }),
    Mention: ($, { handle }) => $.evolve({ body: $.model.body.replace(/@[a-z0-9_-]*$/i, `@${handle} `) }),
    UpdatedBody: ($, { body }) => $.evolve({ body, error: null, answer: null, ...(!body ? { search: null } : {}) }),
    RequestedPost: ($) => {
      const { project, body, posting, search } = $.model
      if (posting || !canPost(body)) return $.model
      const selected = AsyncResult.isSuccess($.queries.memory)
        ? $.queries.memory.value.catalog.find((p) => p.name === project)
        : null
      if (project && !selected) return $.evolve({ error: "Choose an available project or clear the selection." })
      if (search ?? recallIntent(body)) {
        return $.evolve({ posting: true, answer: null, error: null }).run(
          FindWorkCmd.make({
            query: body.trim(),
            project: selected?.id ?? "",
            context: $.props.parentId ?? "",
          }),
        )
      }
      const text = (project ? `[${project}] ` : "") + body.trim()
      if (!canPost(text)) return $.evolve({ error: "Shorten your post to fit the project name." })
      return $.evolve({ posting: true, error: null }).run(
        CreatePostCmd.make({ body: text, parentId: $.props.parentId }),
      )
    },
    SucceededCreatePost: ($, { post }) =>
      $.evolve({ body: "", posting: false, search: null, answer: null }).emit(ComposerEvents.Posted({ post })),
    FailedCreatePost: ($, { reason }) => $.evolve({ posting: false, error: reason }),
    ClickedCancel: ($) => $.emit(ComposerEvents.RequestedClose()),
  },
  view: (h, model) => {
    const { props } = h
    const inline = props.variant === "inline"
    const config = AsyncResult.isSuccess(h.queries.roster) ? h.queries.roster.value : null
    const projects =
      props.parentId === null && AsyncResult.isSuccess(h.queries.memory) ? h.queries.memory.value.catalog : []
    const find = model.search ?? recallIntent(model.body)
    const handoff = command(model.body)
    const proposal = props.suggestion?.match(/^Hand off to @([a-z0-9_-]+)\b/i)?.[1]
    const targets = config?.agents.filter((a) => a.enabled) ?? []
    const prefix = model.body.match(/(?:^|\s)@([a-z0-9_-]*)$/i)?.[1]?.toLowerCase()
    const matches =
      prefix === undefined
        ? []
        : (config?.agents.filter((a) => a.enabled && a.handle.startsWith(prefix)).slice(0, 6) ?? [])
    const route =
      config && props.parentId === null
        ? decideConfiguredRoute({ config, body: model.body, parent: null, liveHandles: new Set() })
        : null
    const dispatcherLabel = config?.dispatcher?.model === "gpt-6.3-astra" ? "GPT-6.3-Astra" : "@dispatcher"
    const destination =
      route?.kind === "mention"
        ? `@${route.agent.handle}`
        : route?.kind === "plan"
          ? route.steps.map((s) => `@${s.handle}`).join(" → ")
          : dispatcherLabel
    const nextAgents = targets.filter((a) => !destination.split(" → ").includes("@" + a.handle))
    const isList = !find && personalList(model.body)
    const numbered =
      props.choices && !props.choices.length
        ? (props.suggestion ?? "").split("\n").filter((line) => /^\s*(?:[a-h]|[1-8])[.)]\s+.{1,150}$/i.test(line))
        : []
    const choices = numbered.length >= 2 && numbered.length <= 8 ? numbered : props.choices
    const diff = diffRequest(model.body)
    const remaining = MAX_POST_LENGTH - model.body.length

    const submitText = model.posting
      ? find
        ? "Finding…"
        : "Posting…"
      : find
        ? "Find"
        : isList
          ? "Save list"
          : handoff?.action === "handoff"
            ? "Hand off"
            : props.submitLabel

    return h.view
      .style({
        borderBottomWidth: inline ? 0 : 1,
        borderColor: colors.border,
        paddingHorizontal: inline ? 12 : 14,
        paddingVertical: inline ? 10 : 12,
        gap: 10,
      })
      .children(
        h.view.style({ flexDirection: "row", gap: 10, alignItems: "flex-start" }).children(
          props.user !== null ? AvatarView(h, props.user, inline ? "sm" : "md") : null,
          h.view.style({ flex: 1, gap: 8 }).children(
            choices
              ? h.view.style({ gap: 6 }).children(
                  h.text
                    .style({ color: colors.amberSoft, fontSize: 12, fontWeight: "700" })
                    .children(choices.length ? "Choose an answer or write your own" : "Waiting for your answer"),
                  h.view.style({ flexDirection: "row", flexWrap: "wrap", gap: 6 }).children(
                    ...choices.map((choice, i) => {
                      const active = model.body === choice
                      const disabled = model.posting || (Boolean(model.body) && !choices.includes(model.body))
                      return Pressable(h, {
                        onPress: ComposerMessage.PickChoice({ choice }),
                        props: { disabled, pressedStyle: { opacity: 0.7 } },
                      })
                        .key(String(i))
                        .style({
                          borderRadius: 12,
                          borderWidth: 1,
                          borderColor: active ? colors.accent : colors.border,
                          backgroundColor: active ? colors.accentBg : colors.surface,
                          paddingHorizontal: 12,
                          paddingVertical: 8,
                          opacity: disabled ? 0.45 : 1,
                        })
                        .children(
                          h.text
                            .style({
                              color: active ? colors.accent : colors.ink,
                              fontSize: 14,
                              fontWeight: "600",
                            })
                            .children(choice),
                        )
                    }),
                  ),
                )
              : null,
            h.input
              .key(`composer-input-${props.parentId ?? "root"}-${props.variant}`)
              .value(model.body)
              .placeholder(props.placeholder)
              .prop("placeholderTextColor", colors.muted)
              .prop("multiline", true)
              .prop("editable", !model.posting)
              .style({
                ...inputStyle,
                minHeight: inline ? 44 : 68,
                maxHeight: 160,
                fontSize: inline ? 15 : 17,
              })
              .on("input", ({ value }) => ComposerMessage.UpdatedBody({ body: value })),
            matches.length > 0
              ? h.view
                  .style({
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface,
                    overflow: "hidden",
                  })
                  .children(
                    ...matches.map((agent, idx) =>
                      Pressable(h, {
                        onPress: ComposerMessage.Mention({ handle: agent.handle }),
                        props: { disabled: model.posting, pressedStyle: { backgroundColor: colors.hover } },
                      })
                        .key(agent.handle)
                        .style({
                          paddingHorizontal: 12,
                          paddingVertical: 9,
                          ...(idx > 0 ? { borderTopWidth: 1, borderColor: colors.border } : {}),
                        })
                        .children(
                          h.text.style({ color: colors.accent, fontSize: 14, fontWeight: "700" }).children(`@${agent.handle}`),
                          h.text
                            .style({ color: colors.muted, fontSize: 12 })
                            .prop("numberOfLines", 1)
                            .children(agent.role || agent.name),
                        ),
                    ),
                  )
              : null,
            model.error ? h.text.style({ color: colors.redSoft, fontSize: 13 }).children(model.error) : null,
            props.parentId && !choices && !model.body
              ? h.view.style({ ...rowStyle, flexWrap: "wrap", gap: 8 }).children(
                  !props.retry
                    ? ActionButton(h, {
                        label: WALKTHROUGH_REQUEST,
                        variant: "ghost",
                        compact: true,
                        onPress: ComposerMessage.Explain(),
                      })
                    : null,
                  targets.length > 0
                    ? h.view.style({ minWidth: 130 }).children(
                        SelectPicker(h, {
                          key: "handoff-picker",
                          props: {
                            title: "Hand off to agent",
                            value: "",
                            placeholder: "Hand off…",
                            compact: true,
                            options: targets.map((a) => ({ value: a.handle, label: `@${a.handle}`, detail: a.name })),
                          },
                          onEmit: {
                            Selected: ({ value }) => (value ? ComposerMessage.Handoff({ handle: value }) : undefined),
                          },
                        }),
                      )
                    : null,
                  proposal && targets.some((a) => a.handle === proposal)
                    ? ActionButton(h, {
                        label: `Accept @${proposal}`,
                        variant: "secondary",
                        compact: true,
                        onPress: ComposerMessage.Handoff({ handle: proposal }),
                      })
                    : null,
                )
              : null,
            handoff?.action === "handoff"
              ? h.text
                  .style({ color: colors.accent, fontSize: 12 })
                  .children(`Send thread context to @${handoff.handle}. Add directions above.`)
              : null,
            find
              ? h.text.style({ color: colors.accent, fontSize: 12 }).children("Search saved work · nothing gets posted")
              : null,
            isList
              ? h.text
                  .style({ color: colors.accent, fontSize: 12, fontWeight: "600" })
                  .children("Personal list · no tasks will run")
              : null,
            !isList && !find && !handoff && model.body && route && !wantsWalkthrough(model.body)
              ? h.view.style({ ...rowStyle, flexWrap: "wrap", gap: 8 }).children(
                  h.text.style({ color: colors.muted, fontSize: 12 }).children(`To ${destination}`),
                  (route.kind === "mention" || route.kind === "plan") && nextAgents.length > 0
                    ? h.view.style({ minWidth: 110 }).children(
                        SelectPicker(h, {
                          key: "next-agent-picker",
                          props: {
                            title: "Add next agent",
                            value: "",
                            placeholder: "Then…",
                            compact: true,
                            disabled: model.posting,
                            options: nextAgents.map((a) => ({ value: a.handle, label: `@${a.handle}`, detail: a.name })),
                          },
                          onEmit: {
                            Selected: ({ value }) => (value ? ComposerMessage.NextAgent({ handle: value }) : undefined),
                          },
                        }),
                      )
                    : null,
                )
              : null,
            !find && wantsWalkthrough(model.body)
              ? h.text
                  .style({ color: colors.accent, fontSize: 12, fontWeight: "600" })
                  .children(
                    diff === "combined"
                      ? "Annotated diff + diagram · read-only"
                      : diff
                        ? "Annotated diff · read-only"
                        : "Diagram walkthrough · read-only",
                  )
              : null,
            model.answer && !model.answer.todoIds
              ? h.view
                  .style({
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface,
                    padding: 12,
                    gap: 8,
                  })
                  .children(
                    h.text.style({ color: colors.muted, fontSize: 12 }).children(model.answer.scope),
                    model.answer.summary
                      ? h.text.style({ color: colors.ink, fontSize: 14, lineHeight: 20 }).children(model.answer.summary.text)
                      : null,
                    !model.answer.matches.length
                      ? h.text
                          .style({ color: colors.muted, fontSize: 13 })
                          .children("No matches. Try a different project or a few distinctive words.")
                      : null,
                    ...model.answer.matches.map((m, i) =>
                      Link(h, { href: postHref(m.id) })
                        .key(m.id)
                        .style({
                          borderRadius: 10,
                          backgroundColor: colors.hover,
                          padding: 10,
                          gap: 2,
                        })
                        .children(
                          h.text
                            .style({ color: colors.accent, fontSize: 14, fontWeight: "700" })
                            .prop("numberOfLines", 1)
                            .children(`${model.answer?.summary?.sources.includes(i + 1) ? "Source · " : ""}${m.title}`),
                          h.text
                            .style({ color: colors.ink, fontSize: 13 })
                            .prop("numberOfLines", 2)
                            .children(m.excerpt),
                          h.text
                            .style({ color: colors.muted, fontSize: 11 })
                            .children(`@${m.handle} · ${new Date(m.date).toLocaleDateString()}`),
                        ),
                    ),
                  )
              : null,
            h.view.style({ ...rowStyle, flexWrap: "wrap", gap: 8, justifyContent: "space-between", paddingTop: 4 }).children(
              h.view.style({ ...rowStyle, gap: 8, flexWrap: "wrap", flex: 1 }).children(
                props.retry && !model.body
                  ? ActionButton(h, {
                      label: "Draft retry",
                      variant: "secondary",
                      compact: true,
                      onPress: ComposerMessage.Retry(),
                    })
                  : null,
                model.body && !handoff
                  ? ActionButton(h, {
                      label: find ? "Post instead" : "Find instead",
                      variant: "ghost",
                      compact: true,
                      disabled: model.posting,
                      onPress: ComposerMessage.ToggleFind(),
                    })
                  : null,
                !model.body && !inline && !props.retry && !props.parentId && route
                  ? h.text.style({ color: colors.muted, fontSize: 12 }).children(`To ${destination}`)
                  : null,
                projects.length > 0 || model.project
                  ? h.view.style({ minWidth: 120, maxWidth: 170 }).children(
                      SelectPicker(h, {
                        key: "project-picker",
                        props: {
                          title: "Project",
                          value: model.project,
                          placeholder: "All projects",
                          compact: true,
                          disabled: model.posting,
                          options: [
                            { value: "", label: "All projects" },
                            ...(model.project && !projects.some((p) => p.name === model.project)
                              ? [{ value: model.project, label: model.project }]
                              : []),
                            ...projects.map((p) => ({ value: p.name, label: p.name })),
                          ],
                        },
                        onEmit: {
                          Selected: ({ value }) => ComposerMessage.Project({ name: value }),
                        },
                      }),
                    )
                  : null,
              ),
              h.view.style({ ...rowStyle, gap: 8 }).children(
                model.body.length > 0 && remaining <= MAX_POST_LENGTH * 0.1
                  ? h.text
                      .style({
                        color: remaining < 0 ? colors.red : colors.amber,
                        fontSize: 12,
                        fontWeight: "700",
                      })
                      .children(String(remaining))
                  : null,
                inline && !choices
                  ? ActionButton(h, {
                      label: "Cancel",
                      variant: "ghost",
                      compact: true,
                      onPress: ComposerMessage.ClickedCancel(),
                    })
                  : null,
                ActionButton(h, {
                  label: submitText,
                  variant: "primary",
                  compact: inline,
                  disabled: !canPost(model.body) || model.posting,
                  onPress: ComposerMessage.RequestedPost(),
                }),
              ),
            ),
          ),
        ),
        model.answer?.todoIds
          ? h.view.style({ gap: 8, paddingTop: 6 }).children(
              h.text
                .style({ color: colors.muted, fontSize: 13 })
                .children(model.answer.todoIds.length ? model.answer.scope : "No matching lists."),
              ...model.answer.todoIds.map((id) => TodoCard(h, { key: `ans-todo-${id}`, props: { id } })),
            )
          : null,
      )
  },
})

export const Composer = ComposerNoDeps.pipe(
  Component.provide(Layer.mergeAll(CreatePostCmd.layer, FindWorkCmd.layer)),
)
