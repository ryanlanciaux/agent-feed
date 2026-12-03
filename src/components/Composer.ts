import { Command, Component, UiSchema } from "@effect/ui";
import { Html, HtmlCommand } from "@effect/ui/html";
import { Effect, Schema } from "effect";

import { Author, MAX_POST_LENGTH, Post } from "../domain/Feed.ts";
import { FeedApi } from "../services/FeedApi.ts";
import { Avatar } from "./Avatar.ts";

export const ComposerMessage = UiSchema.TaggedEnum({
  UpdatedBody: { body: Schema.String },
  RequestedPost: {},
  SucceededCreatePost: { post: Post },
  FailedCreatePost: { reason: Schema.String },
  ClickedCancel: {},
  PressedEscape: {},
});

export const ComposerEvents = UiSchema.TaggedEnum({
  Posted: { post: Post },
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

export const ComposerProps = Schema.Struct({
  parentId: Schema.NullOr(Schema.String),
  placeholder: Schema.String,
  submitLabel: Schema.String,
  user: Schema.NullOr(Author),
  variant: Schema.Literals(["main", "inline"]),
  autoFocus: Schema.Boolean,
});
export type ComposerProps = typeof ComposerProps.Type;

const ComposerModel = Schema.Struct({
  body: Schema.String,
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
  message: ComposerMessage,
  events: ComposerEvents,
}).make({
  init: ($) => {
    const model = { body: "", posting: false, error: null };
    return $.props.autoFocus ? $.set(model).run(HtmlCommand.focus(BodyField, () => undefined).pipe(Command.asNoop)) : model;
  },
  update: {
    UpdatedBody: ($, { body }) => $.evolve({ body, error: null }),
    RequestedPost: ($) =>
      $.model.posting || !canPost($.model.body)
        ? $.model
        : $.evolve({ posting: true, error: null }).run(CreatePost.make({ body: $.model.body.trim(), parentId: $.props.parentId })),
    SucceededCreatePost: ($, { post }) => $.evolve({ body: "", posting: false }).emit(ComposerEvents.Posted({ post })),
    FailedCreatePost: ($, { reason }) => $.evolve({ posting: false, error: reason }),
    ClickedCancel: ($) => $.emit(ComposerEvents.RequestedClose()),
    PressedEscape: ($) => ($.model.body === "" ? $.emit(ComposerEvents.RequestedClose()) : $.model),
  },
  view: (h, model) => {
    const { props } = h;
    const inline = props.variant === "inline";
    return h.form
      .class("flex gap-3", inline ? "px-0 py-2" : "border-b border-border px-4 pt-3 pb-2")
      .attr("aria-label", props.parentId === null ? "Compose post" : "Compose reply")
      .on("submit", ComposerMessage.RequestedPost())
      .children(
        props.user !== null && h.div.class("shrink-0 pt-1").children(Avatar(h, props.user, inline ? "sm" : "md")),
        h.div.class("min-w-0 flex-1").children(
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
          model.error !== null && h.p.class("mt-1 text-[13px] text-[#f4212e]").attr("role", "alert").children(model.error),
          h.div.class("mt-2 flex items-center justify-end gap-3", !inline && "border-t border-border pt-3").children(
            !inline && h.span.class("mr-auto hidden text-[13px] text-muted-foreground sm:inline").children("⌘/Ctrl + Enter to post"),
            model.body.length > 0 && Counter(h, model.body.length),
            inline &&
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
              .children(model.posting ? "Posting…" : props.submitLabel),
          ),
        ),
      );
  },
});

export const Composer = ComposerNoDeps.pipe(Component.provide(CreatePost.layer));
