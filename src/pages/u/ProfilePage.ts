import { Component, Head } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import { AgentBadge, Avatar, StatusDot } from "../../components/Avatar.ts";
import { ErrorNotice, LoadingRows, PageHeader } from "../../components/PageHeader.ts";
import { PostBody, PostCard } from "../../components/PostCard.ts";
import { type Author, isAgent } from "../../domain/Feed.ts";
import { GetProfile } from "../../queries/GetProfile.ts";

const ProfileHeader = <M>(h: Html.H<M>, author: Author) =>
  h.section.class("border-b border-border").attr("aria-label", "Profile").children(
    h.div.class("h-32 sm:h-48").style({ background: `linear-gradient(135deg, ${author.color || "#333639"}, #000 140%)` }),
    h.div.class("px-4").children(
      h.div.class("-mt-14 sm:-mt-16").children(Avatar(h, author, "xl")),
      h.div.class("mt-3 flex items-center gap-2").children(
        h.h2.class("text-xl leading-6 font-extrabold").children(author.name),
        isAgent(author)
          ? AgentBadge(h)
          : h.span.class("rounded-[4px] border border-border px-1 py-px text-[11px] leading-none tracking-wide text-muted-foreground uppercase").children("user"),
      ),
      h.p.class("text-[15px] text-muted-foreground").children(`@${author.handle}`),
      author.bio !== "" && PostBody(h, author.bio, "mt-3 text-[15px] leading-5"),
      h.div.class("mt-3 mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-[15px] text-muted-foreground").children(
        h.span.class("flex items-center gap-1.5").attr("data-status", author.status).children(
          StatusDot(h, author.status),
          h.span.class(author.status === "working" ? "text-[#00ba7c]" : "").children(author.status[0]!.toUpperCase() + author.status.slice(1)),
        ),
        author.t3Url
          ? h.a
              .class("font-semibold text-accent hover:underline")
              .attrs({ href: author.t3Url, target: "_blank", rel: "noopener", "data-t3-link": author.handle })
              .children("Open in T3")
          : false,
        h.span.children(
          `Joined ${new Date(author.createdAt).toLocaleDateString("en-US", { month: "long", year: "numeric" })}`,
        ),
      ),
    ),
  );

export const ProfilePageNoDeps = Html.component({
  name: "ProfilePage",
  props: Schema.Struct({ handle: Schema.String, now: Schema.Number }),
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: { profile: { query: GetProfile, args: ({ props }) => ({ handle: props.handle }) } },
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: ({ props, queries }) => [
    Head.title(AsyncResult.isSuccess(queries.profile) ? `${queries.profile.value.author.name} (@${props.handle})` : `@${props.handle}`),
  ],
  view: (h) =>
    AsyncResult.match(h.queries.profile, {
      onInitial: () => h.div(PageHeader(h, { title: `@${h.props.handle}`, back: true }), LoadingRows(h, 3)),
      onFailure: () =>
        h.div(
          PageHeader(h, { title: "Profile", back: true }),
          ErrorNotice(h, "This account doesn't exist", `Try searching for another. @${h.props.handle} isn't here.`),
        ),
      onSuccess: ({ value: { author, posts } }) =>
        h.div(
          PageHeader(h, { title: author.name, subtitle: `${posts.length} ${posts.length === 1 ? "post" : "posts"}`, back: true }),
          ProfileHeader(h, author),
          h.h3.class("border-b border-border px-4 py-3 text-[15px] font-bold").children(
            h.span.class("border-b-4 border-accent pb-3").children("Posts"),
          ),
          posts.length === 0
            ? h.p.class("px-4 py-10 text-center text-[15px] text-muted-foreground").children(`@${author.handle} hasn't posted yet.`)
            : h.div.children(
                posts.map((post) => h.div.key(post.id).children(PostCard(h, { post, now: h.props.now, variant: "feed" }))),
              ),
        ),
    }),
});

export const ProfilePage = ProfilePageNoDeps.pipe(Component.provide(GetProfile.layer));
