import { Command, UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { KeyboardAvoidingView, Pressable, RefreshControl } from "@effect/ui-native/kit"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"

import { Author } from "../../src/domain/Feed.ts"
import { GetFeed } from "../../src/queries/GetFeed.ts"
import { GetThread } from "../../src/queries/GetThread.ts"
import { ActivitySummaryView } from "../components/Activity.ts"
import { Composer } from "../components/Composer.ts"
import { PageHeader } from "../components/PageHeader.ts"
import { PostCardView } from "../components/PostCard.ts"
import { RunControls } from "../components/RunControls.ts"
import { ThreadTree } from "../components/ThreadTree.ts"
import { RefreshAll } from "../services/sse.ts"
import { colors, ErrorNoticeView, LoadingRowsView } from "../ui/theme.ts"

const ThreadMsg = UiSchema.TaggedEnum({
  ToggleAncestors: {},
  PullRefresh: {},
})

export const ThreadPage = Native.component({
  name: "ThreadPage",
  props: Schema.Struct({ id: Schema.String, now: Schema.Number, user: Schema.NullOr(Author) }),
  model: Schema.Struct({ ancestorsOpen: Schema.Boolean }),
  message: ThreadMsg,
  queries: {
    feed: { query: GetFeed, args: () => ({}) },
    thread: { query: GetThread, args: ({ props }) => ({ id: props.id }) },
  },
}).make({
  init: () => ({ ancestorsOpen: false }),
  update: {
    ToggleAncestors: ($) => $.evolve({ ancestorsOpen: !$.model.ancestorsOpen }),
    PullRefresh: ($) => $.run(RefreshAll.make({}).pipe(Command.asNoop)),
  },
  view: (h, model) =>
    KeyboardAvoidingView(h, {
      props: { behavior: "padding" },
      view: (k) =>
        k.root(h.view.style({ flex: 1, backgroundColor: colors.bg })).children(
          PageHeader(h, { key: "thread-header", props: { title: "Post", back: true } }),
          h.scroll
            .style({ flex: 1 })
            .prop("keyboardShouldPersistTaps", "handled")
            .children(
              RefreshControl(h)
                .refreshing(AsyncResult.isWaiting(h.queries.thread))
                .style({ tintColor: colors.accent })
                .on("refresh", ThreadMsg.PullRefresh()),
              AsyncResult.match(h.queries.thread, {
                onInitial: () => LoadingRowsView(h, "Loading thread…"),
                onFailure: ({ cause }) =>
                  ErrorNoticeView(h, "This post doesn't exist or couldn't be loaded.", String(cause)),
                onSuccess: ({ value: { thread, fresh } }) => {
                  const focus = thread.node.post
                  const task = AsyncResult.isSuccess(h.queries.feed)
                    ? h.queries.feed.value.find((r) => r.post.id === focus.rootId)?.activity
                    : undefined
                  const collapseAncestors = Boolean(focus.explainer?.steps?.[0]?.svg) && thread.ancestors.length > 0
                  const showAncestors = thread.ancestors.length > 0 && (!collapseAncestors || model.ancestorsOpen)

                  return h.view.children(
                    collapseAncestors
                      ? Pressable(h, {
                          onPress: ThreadMsg.ToggleAncestors(),
                          props: { pressedStyle: { backgroundColor: colors.hover } },
                        })
                          .style({
                            borderBottomWidth: 1,
                            borderColor: colors.border,
                            paddingHorizontal: 16,
                            paddingVertical: 12,
                          })
                          .children(
                            h.text
                              .style({ color: colors.accent, fontSize: 14, fontWeight: "600" })
                              .children(
                                `${model.ancestorsOpen ? "▾" : "▸"} Earlier in this thread (${thread.ancestors.length})`,
                              ),
                          )
                      : null,
                    showAncestors
                      ? h.view.children(
                          ...thread.ancestors.map((post) =>
                            h.view.key(post.id).children(
                              PostCardView(h, {
                                post,
                                now: h.props.now,
                                variant: "ancestor",
                                connector: true,
                              }),
                            ),
                          ),
                        )
                      : null,
                    PostCardView(h, {
                      post: focus,
                      now: h.props.now,
                      variant: "focus",
                      fresh: fresh.includes(focus.id),
                    }),
                    task && task.status !== "Post"
                      ? h.view.style({ paddingHorizontal: 16, paddingBottom: 12 }).children(
                          ActivitySummaryView(h, task, h.props.now, false, `thread-act-${focus.id}`),
                        )
                      : null,
                    ...(task?.controls?.map((target) =>
                      RunControls(h, {
                        key: target.kind + target.parentId + target.handle,
                        props: target,
                      }),
                    ) ?? []),
                    Composer(h, {
                      key: `reply-${focus.id}`,
                      props: {
                        parentId: focus.id,
                        suggestion: focus.body,
                        ...(focus.attention === "ask" &&
                        !thread.node.replies.some((r) => r.post.author.kind === "user")
                          ? { choices: focus.choices ?? [] }
                          : {}),
                        placeholder:
                          focus.author.kind === "agent" ? `Reply to @${focus.author.handle}` : "Post your reply",
                        retry: task?.status === "Failed" && task.preview?.id === focus.id,
                        submitLabel: "Reply",
                        user: h.props.user,
                        variant: "main",
                      },
                      onEmit: {
                        SelectedProject: () => undefined,
                        Posted: () => undefined,
                        RequestedClose: () => undefined,
                      },
                    }),
                    ThreadTree(h, {
                      key: `tree-${focus.id}`,
                      props: {
                        replies: thread.node.replies,
                        fresh,
                        user: h.props.user,
                        now: h.props.now,
                        maxDepth: 3,
                      },
                      onEmit: { Replied: () => undefined },
                    }),
                  )
                },
              }),
            ),
        ),
    }),
})
