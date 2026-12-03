import { Component, Head } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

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
  queries: { thread: { query: GetThread, args: ({ props }) => ({ id: props.id }) } },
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
          return h.div(
            thread.ancestors.length > 0 &&
              h.div.class("pt-1").attr("aria-label", "Earlier in this thread").children(
                thread.ancestors.map((post) =>
                  h.div.key(post.id).children(PostCard(h, { post, now: h.props.now, variant: "ancestor", connector: true })),
                ),
              ),
            PostCard(h, { post: focus, now: h.props.now, variant: "focus", fresh: fresh.includes(focus.id) }),
            Composer(h, {
              key: `reply-${focus.id}`,
              props: {
                parentId: focus.id,
                placeholder: "Post your reply",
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
