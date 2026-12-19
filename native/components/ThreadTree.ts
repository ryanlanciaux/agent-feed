import { UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { Pressable } from "@effect/ui-native/kit"
import { Schema } from "effect"

import { Author, countNodes, Post, ThreadNode } from "../../src/domain/Feed.ts"
import { ActionButton, colors } from "../ui/theme.ts"
import { Composer } from "./Composer.ts"
import { PostCardView } from "./PostCard.ts"

export const ThreadTreeMessage = UiSchema.TaggedEnum({
  ToggleLayout: {},
  ClickedReply: { id: Schema.String },
  PostedReply: { post: Post },
  RequestedCloseReplyComposer: {},
  ClickedShowMore: { id: Schema.String },
})

export const ThreadTreeEvents = UiSchema.TaggedEnum({
  Replied: { post: Post },
})

export const ThreadTreeProps = Schema.Struct({
  replies: Schema.Array(ThreadNode),
  fresh: Schema.Array(Schema.String),
  user: Schema.NullOr(Author),
  now: Schema.Number,
  maxDepth: Schema.Number,
})

function chronological(replies: ReadonlyArray<ThreadNode>): Array<ThreadNode> {
  const pending = [...replies]
  const rows: Array<ThreadNode> = []
  while (pending.length) {
    const node = pending.pop()!
    pending.push(...node.replies)
    rows.push({ post: node.post, replies: [] })
  }
  return rows.sort((a, b) => a.post.id.localeCompare(b.post.id))
}

const ThreadTreeDef = Native.component({
  name: "ThreadTree",
  props: ThreadTreeProps,
  model: Schema.Struct({
    flat: Schema.Boolean,
    replyingTo: Schema.NullOr(Schema.String),
    expanded: Schema.Array(Schema.String),
  }),
  message: ThreadTreeMessage,
  events: ThreadTreeEvents,
})

type TreeMsg = typeof ThreadTreeMessage.Type
type TreeModel = {
  readonly flat: boolean
  readonly replyingTo: string | null
  readonly expanded: ReadonlyArray<string>
}

export const ThreadTree = ThreadTreeDef.make({
  init: () => ({ flat: true, replyingTo: null, expanded: [] }),
  update: {
    ToggleLayout: ($) => $.evolve({ flat: !$.model.flat }),
    ClickedReply: ($, { id }) => $.evolve({ replyingTo: id }),
    RequestedCloseReplyComposer: ($) => $.evolve({ replyingTo: null }),
    PostedReply: ($, { post }) =>
      $.evolve({
        replyingTo: null,
        expanded: (expanded) =>
          post.parentId === null || expanded.includes(post.parentId) ? expanded : [...expanded, post.parentId],
      }).emit(ThreadTreeEvents.Replied({ post })),
    ClickedShowMore: ($, { id }) =>
      $.evolve({ expanded: (expanded) => (expanded.includes(id) ? expanded : [...expanded, id]) }),
  },
  view: (h, model: TreeModel) => {
    const renderNode = (node: ThreadNode, depth: number): any => {
      const { post, replies } = node
      const expanded = depth < h.props.maxDepth || model.expanded.includes(post.id)
      const replying = model.replyingTo === post.id
      const showChildren = replies.length > 0 && expanded
      const indent = Math.min(depth, 4) * 14

      return h.view
        .key(post.id)
        .style({
          marginLeft: indent,
          ...(depth > 0 ? { borderLeftWidth: 1, borderColor: colors.border } : { borderBottomWidth: 1, borderColor: colors.border }),
        })
        .children(
          PostCardView(h, {
            post,
            now: h.props.now,
            variant: "reply",
            showParent: model.flat,
            fresh: h.props.fresh.includes(post.id),
            connector: showChildren || replying,
            onReply: replying
              ? ThreadTreeMessage.RequestedCloseReplyComposer()
              : ThreadTreeMessage.ClickedReply({ id: post.id }),
            replying,
          }),
          replying
            ? h.view.style({ backgroundColor: colors.hover, borderTopWidth: 1, borderColor: colors.border }).children(
                Composer(h, {
                  key: `reply-${post.id}`,
                  props: {
                    parentId: post.id,
                    suggestion: post.body,
                    ...(post.attention === "ask" && !replies.some((r) => r.post.author.kind === "user")
                      ? { choices: post.choices ?? [] }
                      : {}),
                    placeholder: `Reply to @${post.author.handle}`,
                    submitLabel: "Reply",
                    user: h.props.user,
                    variant: "inline",
                  },
                  onEmit: {
                    SelectedProject: () => undefined,
                    Posted: ({ post: created }) => ThreadTreeMessage.PostedReply({ post: created }),
                    RequestedClose: () => ThreadTreeMessage.RequestedCloseReplyComposer(),
                  },
                }),
              )
            : null,
          ...(showChildren ? replies.map((child) => renderNode(child, depth + 1)) : []),
          replies.length > 0 && !expanded
            ? h.view.style({ paddingHorizontal: 16, paddingBottom: 10 }).children(
                Pressable(h, {
                  onPress: ThreadTreeMessage.ClickedShowMore({ id: post.id }),
                  props: { pressedStyle: { opacity: 0.7 } },
                })
                  .style({ paddingVertical: 6 })
                  .children(
                    h.text
                      .style({ color: colors.accent, fontSize: 14, fontWeight: "600" })
                      .children(
                        `Show ${countNodes(replies)} more ${countNodes(replies) === 1 ? "reply" : "replies"}`,
                      ),
                  ),
              )
            : null,
        )
    }

    if (h.props.replies.length === 0) {
      return h.view.style({ paddingHorizontal: 16, paddingVertical: 32, alignItems: "center" }).children(
        h.text.style({ color: colors.muted, fontSize: 15 }).children("No replies yet."),
      )
    }

    const hasNested = h.props.replies.some((r) => r.replies.length > 0)
    const nodes = model.flat ? chronological(h.props.replies) : h.props.replies

    return h.view.style({ paddingBottom: 40 }).children(
      hasNested
        ? h.view.style({ paddingHorizontal: 14, paddingTop: 10, paddingBottom: 4, alignItems: "flex-start" }).children(
            ActionButton(h, {
              label: model.flat ? "Show nested replies" : "Show chronological replies",
              variant: "ghost",
              compact: true,
              onPress: ThreadTreeMessage.ToggleLayout(),
            }),
          )
        : null,
      ...nodes.map((node) => renderNode(node, 0)),
    )
  },
})
