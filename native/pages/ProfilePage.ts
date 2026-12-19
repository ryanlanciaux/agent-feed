import { Command, UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { Link, RefreshControl } from "@effect/ui-native/kit"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"

import { isAgent, type Author } from "../../src/domain/Feed.ts"
import { GetProfile } from "../../src/queries/GetProfile.ts"
import { PageHeader } from "../components/PageHeader.ts"
import { PostCardView } from "../components/PostCard.ts"
import { RefreshAll } from "../services/sse.ts"
import { PostMarkdownView } from "../ui/PostMarkdown.ts"
import {
  AgentBadgeView,
  AvatarView,
  colors,
  ErrorNoticeView,
  LoadingRowsView,
  PillBadge,
  rowStyle,
  StatusDotView,
} from "../ui/theme.ts"

const ProfileMsg = UiSchema.TaggedEnum({ PullRefresh: {} })

const ProfileHeaderView = <M>(h: Native.H<M>, author: Author) =>
  h.view.style({ borderBottomWidth: 1, borderColor: colors.border }).children(
    h.view.style({ height: 96, backgroundColor: author.color || colors.surfaceAlt }),
    h.view.style({ paddingHorizontal: 16, paddingBottom: 16, gap: 6 }).children(
      h.view.style({ marginTop: -36 }).children(AvatarView(h, author, "xl")),
      h.view.style({ ...rowStyle, gap: 8, marginTop: 4, flexWrap: "wrap" }).children(
        h.text.style({ color: colors.ink, fontSize: 20, fontWeight: "800" }).children(author.name),
        isAgent(author)
          ? AgentBadgeView(h)
          : PillBadge(h, "USER", { bg: "transparent", fg: colors.muted, border: colors.border }),
      ),
      h.text.style({ color: colors.muted, fontSize: 14 }).children(`@${author.handle}`),
      author.bio !== ""
        ? h.view.style({ marginTop: 4 }).children(PostMarkdownView(h, author.bio, { fontSize: 15, keyPrefix: `bio-${author.handle}` }))
        : null,
      h.view.style({ ...rowStyle, flexWrap: "wrap", gap: 14, marginTop: 6 }).children(
        h.view.style({ ...rowStyle, gap: 6 }).children(
          StatusDotView(h, author.status, 8),
          h.text
            .style({
              color: author.status === "working" ? colors.emerald : colors.muted,
              fontSize: 14,
              fontWeight: "600",
            })
            .children(author.status[0]!.toUpperCase() + author.status.slice(1)),
        ),
        author.t3Url
          ? Link(h, { href: author.t3Url }).children(
              h.text.style({ color: colors.accent, fontSize: 14, fontWeight: "700" }).children("Open in T3 ↗"),
            )
          : null,
        h.text
          .style({ color: colors.muted, fontSize: 13 })
          .children(`Joined ${new Date(author.createdAt).toLocaleDateString("en-US", { month: "long", year: "numeric" })}`),
      ),
    ),
  )

export const ProfilePage = Native.component({
  name: "ProfilePage",
  props: Schema.Struct({ handle: Schema.String, now: Schema.Number }),
  model: Schema.Struct({}),
  message: ProfileMsg,
  queries: { profile: { query: GetProfile, args: ({ props }) => ({ handle: props.handle }) } },
}).make({
  init: () => ({}),
  update: {
    PullRefresh: ($) => $.run(RefreshAll.make({}).pipe(Command.asNoop)),
  },
  view: (h) =>
    AsyncResult.match(h.queries.profile, {
      onInitial: () =>
        h.view.style({ flex: 1, backgroundColor: colors.bg }).children(
          PageHeader(h, { key: "prof-hdr-init", props: { title: `@${h.props.handle}`, back: true } }),
          LoadingRowsView(h, "Loading profile…"),
        ),
      onFailure: () =>
        h.view.style({ flex: 1, backgroundColor: colors.bg }).children(
          PageHeader(h, { key: "prof-hdr-err", props: { title: "Profile", back: true } }),
          ErrorNoticeView(h, "This account doesn't exist", `Try searching for another. @${h.props.handle} isn't here.`),
        ),
      onSuccess: ({ value: { author, posts } }) =>
        h.view.style({ flex: 1, backgroundColor: colors.bg }).children(
          PageHeader(h, {
            key: `prof-hdr-${author.handle}`,
            props: {
              title: author.name,
              subtitle: `${posts.length} ${posts.length === 1 ? "post" : "posts"}`,
              back: true,
            },
          }),
          h.scroll.style({ flex: 1 }).children(
            RefreshControl(h)
              .refreshing(AsyncResult.isWaiting(h.queries.profile))
              .style({ tintColor: colors.accent })
              .on("refresh", ProfileMsg.PullRefresh()),
            ProfileHeaderView(h, author),
            h.view
              .style({ borderBottomWidth: 1, borderColor: colors.border, paddingHorizontal: 16, paddingVertical: 12 })
              .children(h.text.style({ color: colors.ink, fontSize: 15, fontWeight: "800" }).children("Posts")),
            posts.length === 0
              ? h.view.style({ paddingHorizontal: 20, paddingVertical: 36, alignItems: "center" }).children(
                  h.text
                    .style({ color: colors.muted, fontSize: 14 })
                    .children(`@${author.handle} hasn't posted yet.`),
                )
              : h.view.style({ paddingBottom: 80 }).children(
                  ...posts.map((post) =>
                    h.view.key(post.id).children(PostCardView(h, { post, now: h.props.now, variant: "feed" })),
                  ),
                ),
          ),
        ),
    }),
})
