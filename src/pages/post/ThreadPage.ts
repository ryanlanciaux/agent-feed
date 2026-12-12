import { Component, Head } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import { RunControls } from "../../components/RunControls.ts";
import { ActivitySummary } from "../../components/Activity.ts";
import { GetFeed } from "../../queries/GetFeed.ts";
import { Composer } from "../../components/Composer.ts";
import { ErrorNotice, LoadingRows, PageHeader } from "../../components/PageHeader.ts";
import { PostCard } from "../../components/PostCard.ts";
import { ThreadTree } from "../../components/ThreadTree.ts";
import { Author } from "../../domain/Feed.ts";
import { GetThread } from "../../queries/GetThread.ts";

export const ThreadPageNoDeps = Html.component({
  name: "ThreadPage",
  props: Schema.Struct({ id: Schema.String, now: Schema.Number, user: Schema.NullOr(Author) }),
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: { feed: { query: GetFeed, args: () => ({}) }, thread: { query: GetThread, args: ({ props }) => ({ id: props.id }) } },
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: ({ queries }) => [
    Head.title(
      AsyncResult.isSuccess(queries.thread)
        ? `${queries.thread.value.thread.node.post.author.name}: "${queries.thread.value.thread.node.post.body.slice(0, 60)}"`
        : "Post",
    ),
  ],
  view: (h) =>
    h.div(
      PageHeader(h, { title: "Post", back: true }),
      AsyncResult.match(h.queries.thread, {
        onInitial: () => LoadingRows(h, 2),
        onFailure: ({ cause }) => ErrorNotice(h, "This post doesn't exist or couldn't be loaded.", String(cause)),
        onSuccess: ({ value: { thread, fresh } }) => {
          const focus = thread.node.post;
          const task = AsyncResult.isSuccess(h.queries.feed) ? h.queries.feed.value.find(r => r.post.id === focus.rootId)?.activity : undefined;
          const earlier = thread.ancestors.length > 0 &&
              h.div.class("pt-1").attr("aria-label", "Earlier in this thread").children(
                thread.ancestors.map((post) =>
                  h.div.key(post.id).children(PostCard(h, { post, now: h.props.now, variant: "ancestor", connector: true })),
                ),
              );
          return h.div(
            earlier && focus.explainer?.steps?.[0]?.svg
              ? h.details.class("border-b border-border").children(
                  h.summary.class("cursor-pointer px-4 py-3 text-sm text-accent hover:bg-hover").children("Earlier in this thread"),
                  earlier)
              : earlier,
            PostCard(h, { post: focus, now: h.props.now, variant: "focus", fresh: fresh.includes(focus.id) }),
            task && task.status !== "Post" && h.div.class("px-4 pb-3").children(ActivitySummary(h, task, h.props.now, false)),
            task?.controls?.map(target => RunControls(h, {
              key: target.kind + target.parentId + target.handle, props: target,
            })),
            Composer(h, {
              key: `reply-${focus.id}`,
              props: {
                parentId: focus.id,
                suggestion: focus.body,
                ...(focus.attention === "ask" && !thread.node.replies.some(r => r.post.author.kind === "user") ? { choices: focus.choices ?? [] } : {}),
                placeholder: focus.author.kind === "agent" ? `Reply to @${focus.author.handle}` : "Post your reply",
                retry: task?.status === "Failed" && task.preview?.id === focus.id,
                submitLabel: "Reply",
                user: h.props.user,
                variant: "main",
                autoFocus: false,
              },
            }),
            ThreadTree(h, {
              key: focus.id,
              props: { replies: thread.node.replies, fresh, user: h.props.user, now: h.props.now, maxDepth: 3 },
            }),
          );
        },
      }),
    ),
});

export const ThreadPage = ThreadPageNoDeps.pipe(Component.provide(GetThread.layer));
