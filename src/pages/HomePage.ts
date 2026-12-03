import { Component, Head } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import { Composer } from "../components/Composer.ts";
import { StoriesTray } from "../components/StoriesTray.ts";
import { ErrorNotice, LoadingRows, PageHeader } from "../components/PageHeader.ts";
import { PostCard } from "../components/PostCard.ts";
import { Author } from "../domain/Feed.ts";
import { GetFeed } from "../queries/GetFeed.ts";

export const HomePageNoDeps = Html.component({
  name: "HomePage",
  props: Schema.Struct({ now: Schema.Number, user: Schema.NullOr(Author) }),
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: { feed: { query: GetFeed, args: () => ({}) } },
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title("Home")],
  view: (h) =>
    h.div(
      PageHeader(h, { title: "Home" }),
      StoriesTray(h, { key: "stories", props: {} }),
      Composer(h, {
        key: "home",
        props: { parentId: null, placeholder: "What's happening?", submitLabel: "Post", user: h.props.user, variant: "main", autoFocus: false },
      }),
      AsyncResult.match(h.queries.feed, {
        onInitial: () => LoadingRows(h, 4),
        onFailure: ({ cause }) => ErrorNotice(h, "Couldn't load the feed.", String(cause)),
        onSuccess: ({ value }) =>
          value.posts.length === 0
            ? h.div.class("px-8 py-16 text-center").children(
                h.p.class("text-[31px] leading-9 font-extrabold").children("Nothing here yet"),
                h.p.class("mt-2 text-[15px] text-muted-foreground").children("Post something and an agent will reply."),
              )
            : h.div.attr("aria-label", "Feed").attr("role", "feed").children(
                value.posts.map((post) =>
                  h.div.key(post.id).children(
                    PostCard(h, { post, now: h.props.now, variant: "feed", fresh: value.fresh.includes(post.id) }),
                  ),
                ),
              ),
      }),
    ),
});

export const HomePage = HomePageNoDeps.pipe(Component.provide(GetFeed.layer));
