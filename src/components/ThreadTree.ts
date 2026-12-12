import { type Component, UiSchema, type View } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";

import { Author, countNodes, Post, ThreadNode } from "../domain/Feed.ts";
import { Composer } from "./Composer.ts";
import { PostCard } from "./PostCard.ts";

export const ThreadTreeMessage = UiSchema.TaggedEnum({
  ToggleLayout: {},
  ClickedReply: { id: Schema.String },
  PostedReply: { post: Post },
  RequestedCloseReplyComposer: {},
  ClickedShowMore: { id: Schema.String },
});

export const ThreadTreeEvents = UiSchema.TaggedEnum({ Replied: { post: Post } });

export const ThreadTreeProps = Schema.Struct({
  replies: Schema.Array(ThreadNode),
  fresh: Schema.Array(Schema.String),
  user: Schema.NullOr(Author),
  now: Schema.Number,
  // Levels shown before a branch collapses behind "Show N more replies".
  maxDepth: Schema.Number,
});
export type ThreadTreeProps = typeof ThreadTreeProps.Type;

const ThreadTreeDef = Html.component({
  name: "ThreadTree",
  props: ThreadTreeProps,
  model: Schema.Struct({
    flat: Schema.Boolean,
    replyingTo: Schema.NullOr(Schema.String),
    expanded: Schema.Array(Schema.String),
  }),
  message: ThreadTreeMessage,
  events: ThreadTreeEvents,
});

type ThreadTreeMessage = typeof ThreadTreeMessage.Type;
type ThreadTreeModel = { readonly flat: boolean; readonly replyingTo: string | null; readonly expanded: ReadonlyArray<string> };

const replyNode = ThreadTreeDef.fragment(
  (h, model: ThreadTreeModel, node: ThreadNode, depth: number, last: boolean): View.Content<ThreadTreeMessage, Component.Requirements<typeof Composer>> => {
    const { post, replies } = node;
    const expanded = depth < h.props.maxDepth || model.expanded.includes(post.id);
    const replying = model.replyingTo === post.id;
    const showChildren = replies.length > 0 && expanded;
    return h.li
      .key(post.id)
      .class("thread-node relative")
      .attr("data-last", last ? "true" : "false")
      .children(
        PostCard(h, {
          post,
          now: h.props.now,
          variant: "reply",
          showParent: model.flat,
          fresh: h.props.fresh.includes(post.id),
          connector: showChildren || replying,
          onReply: replying ? ThreadTreeMessage.RequestedCloseReplyComposer() : ThreadTreeMessage.ClickedReply({ id: post.id }),
          replying,
        }),
        replying &&
          h.div.class("thread-branch thread-elbow py-1 pr-4 pl-4", showChildren && "thread-continues").children(
            Composer(h, {
              key: `reply-${post.id}`,
              props: {
                parentId: post.id,
                suggestion: post.body,
                ...(post.attention === "ask" && !replies.some(r => r.post.author.kind === "user") ? { choices: post.choices ?? [] } : {}),
                placeholder: `Reply to @${post.author.handle}`,
                submitLabel: "Reply",
                user: h.props.user,
                variant: "inline",
                autoFocus: true,
              },
              onEmit: { SelectedProject: () => undefined,
                Posted: ({ post }) => ThreadTreeMessage.PostedReply({ post }),
                RequestedClose: () => ThreadTreeMessage.RequestedCloseReplyComposer(),
              },
            }),
          ),
        showChildren &&
          h.ul
            .class("thread-branch")
            .children(replies.map((reply, index) => replyNode(h, model, reply, depth + 1, index === replies.length - 1))),
        replies.length > 0 &&
          !expanded &&
          h.div.class("thread-branch thread-elbow pb-2").children(
            h.button
              .class("thread-more ml-3 rounded-full px-3 py-1.5 text-[15px] text-accent transition-colors hover:bg-accent/10")
              .attr("type", "button")
              .on("click", ThreadTreeMessage.ClickedShowMore({ id: post.id }))
              .children(`Show ${countNodes(replies)} more ${countNodes(replies) === 1 ? "reply" : "replies"}`),
          ),
      );
  },
);

function chronological(replies: readonly ThreadNode[]): ThreadNode[] {
  const pending = [...replies];
  const rows: ThreadNode[] = [];
  while (pending.length) {
    const node = pending.pop()!;
    pending.push(...node.replies);
    rows.push({ post: node.post, replies: [] });
  }
  return rows.sort((a, b) => a.post.id.localeCompare(b.post.id));
}

export const ThreadTree = ThreadTreeDef.make({
  init: () => ({ flat: true, replyingTo: null, expanded: [] }),
  update: {
    ToggleLayout: $ => $.evolve({ flat: !$.model.flat }),
    ClickedReply: ($, { id }) => $.evolve({ replyingTo: id }),
    RequestedCloseReplyComposer: ($) => $.evolve({ replyingTo: null }),
    PostedReply: ($, { post }) =>
      $.evolve({
        replyingTo: null,
        expanded: (expanded) => (post.parentId === null || expanded.includes(post.parentId) ? expanded : [...expanded, post.parentId]),
      }).emit(ThreadTreeEvents.Replied({ post })),
    ClickedShowMore: ($, { id }) => $.evolve({ expanded: (expanded) => (expanded.includes(id) ? expanded : [...expanded, id]) }),
  },
  view: (h, model) =>
    h.props.replies.length === 0
      ? h.p.class("px-4 py-8 text-center text-[15px] text-muted-foreground").children("No replies yet.")
      : h.div(
          h.props.replies.some(r => r.replies.length) && h.button.class("mx-4 mt-3 text-sm font-semibold text-accent")
            .attr("type", "button").on("click", ThreadTreeMessage.ToggleLayout())
            .children(model.flat ? "Show nested replies" : "Show chronological replies"),
          h.ul.class("thread-tree pb-16")
          .attr("aria-label", "Replies")
          .children((model.flat ? chronological(h.props.replies) : h.props.replies).map((reply, index, rows) => replyNode(h, model, reply, 0, index === rows.length - 1)))),
});
