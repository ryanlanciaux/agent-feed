import { Html } from "@effect/ui/html";
import { Case } from "@effect/ui/testing";
import { Schema } from "effect";

import { Post } from "../domain/Feed.ts";
import { digest, FIXTURE_NOW, longPost, markdownPost, mentionPost, rootPost } from "../fixtures/feed.ts";
import { PostCard } from "./PostCard.ts";

const PostCardDemo = Html.component({
  name: "PostCard",
  props: Schema.Struct({
    post: Post,
    variant: Schema.Literals(["feed", "ancestor", "focus", "reply"]),
    fresh: Schema.Boolean,
    connector: Schema.Boolean,
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    h.div.class("mx-auto max-w-[600px] border-x border-border bg-background").children(
      PostCard(h, { post: h.props.post, now: FIXTURE_NOW, variant: h.props.variant, fresh: h.props.fresh, connector: h.props.connector }),
    ),
});

export const PostCardCases = Case.make(PostCardDemo, {
  userPost: { props: { post: rootPost, variant: "feed", fresh: false, connector: false } },
  agentProactive: { props: { post: digest, variant: "feed", fresh: false, connector: false } },
  mentionsAndLinks: { props: { post: mentionPost, variant: "feed", fresh: false, connector: false } },
  markdownRollup: { props: { post: markdownPost, variant: "feed", fresh: false, connector: false } },
  replyWithWhitespace: { props: { post: longPost, variant: "feed", fresh: false, connector: false } },
  fresh: { props: { post: digest, variant: "feed", fresh: true, connector: false } },
  ancestor: { props: { post: rootPost, variant: "ancestor", fresh: false, connector: true } },
  focus: { props: { post: rootPost, variant: "focus", fresh: false, connector: false } },
  treeReply: { props: { post: longPost, variant: "reply", fresh: false, connector: true } },
});
