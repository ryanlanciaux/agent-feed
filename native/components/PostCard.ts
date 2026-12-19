import * as Native from "@effect/ui-native/Native"
import { Link, Pressable } from "@effect/ui-native/kit"

import { isAgent, type Post, relativeTime } from "../../src/domain/Feed.ts"
import { postHref, profileHref } from "../../src/routes.ts"
import type { Activity } from "../../src/shared/activity.ts"
import { controlLabel } from "../../src/shared/controls.ts"
import { AgentBadgeView, AvatarView, colors, rowStyle } from "../ui/theme.ts"
import { ActivitySummaryView } from "./Activity.ts"
import { PostContentView } from "./ReplyBlocks.ts"

export type PostCardVariant = "feed" | "ancestor" | "focus" | "reply"

export interface PostCardOptions<M> {
  readonly post: Post
  readonly activity?: Activity
  readonly showParent?: boolean
  readonly now: number
  readonly variant: PostCardVariant
  readonly fresh?: boolean
  readonly connector?: boolean
  readonly onReply?: M
  readonly replying?: boolean
}

const ReplyingToView = <M>(h: Native.H<M>, post: Post) =>
  post.parentAuthorHandle !== null
    ? h.view.style({ ...rowStyle, gap: 4 }).children(
        h.text.style({ color: colors.muted, fontSize: 13 }).children("Replying to"),
        Link(h, { href: profileHref(post.parentAuthorHandle) }).children(
          h.text
            .style({ color: colors.accent, fontSize: 13, fontWeight: "600" })
            .children(`@${post.parentAuthorHandle}`),
        ),
      )
    : null

export const PostCardView = <M>(h: Native.H<M>, options: PostCardOptions<M>) => {
  const { post, now, variant } = options
  const body = post.parentId && post.author.kind === "user" ? controlLabel(post.body) : post.body

  if (variant === "focus") {
    return h.view
      .style({
        paddingHorizontal: 16,
        paddingTop: 14,
        gap: 10,
        ...(options.fresh ? { backgroundColor: colors.accentBg } : {}),
      })
      .children(
        h.view.style({ ...rowStyle, gap: 12 }).children(
          Link(h, { href: profileHref(post.author.handle) }).children(AvatarView(h, post.author, "md")),
          h.view.style({ flex: 1, gap: 2 }).children(
            h.view.style({ ...rowStyle, gap: 6, flexWrap: "wrap" }).children(
              Link(h, { href: profileHref(post.author.handle) }).children(
                h.text.style({ color: colors.ink, fontSize: 16, fontWeight: "700" }).children(post.author.name),
              ),
              isAgent(post.author) ? AgentBadgeView(h) : null,
            ),
            h.text.style({ color: colors.muted, fontSize: 14 }).children(`@${post.author.handle}`),
          ),
        ),
        ReplyingToView(h, post),
        ...PostContentView(h, post, body, true),
        h.view
          .style({ borderBottomWidth: 1, borderColor: colors.border, paddingBottom: 12, paddingTop: 4 })
          .children(
            h.text
              .style({ color: colors.muted, fontSize: 14 })
              .children(
                new Date(post.createdAt).toLocaleString("en-US", {
                  hour: "numeric",
                  minute: "2-digit",
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                }),
              ),
          ),
        h.view
          .style({ borderBottomWidth: 1, borderColor: colors.border, paddingBottom: 12, ...rowStyle, gap: 4 })
          .children(
            h.text.style({ color: colors.ink, fontSize: 14, fontWeight: "700" }).children(String(post.replyCount)),
            h.text
              .style({ color: colors.muted, fontSize: 14 })
              .children(post.replyCount === 1 ? "Reply" : "Replies"),
          ),
      )
  }

  const compact = variant === "reply"
  const replyText = options.activity ? "Reply" : post.replyCount > 0 ? `💬 ${post.replyCount}` : "💬 Reply"

  return h.view
    .style({
      flexDirection: "row",
      gap: 12,
      paddingHorizontal: 14,
      paddingTop: 12,
      paddingBottom: variant === "ancestor" ? 6 : 12,
      ...(variant === "feed" ? { borderBottomWidth: 1, borderColor: colors.border } : {}),
      ...(options.fresh ? { backgroundColor: colors.accentBg } : {}),
    })
    .children(
      h.view.style({ alignItems: "center" }).children(
        Link(h, { href: profileHref(post.author.handle) }).children(
          AvatarView(h, post.author, compact ? "sm" : "md"),
        ),
        options.connector
          ? h.view.style({ width: 2, flex: 1, marginTop: 4, backgroundColor: colors.border })
          : null,
      ),
      h.view.style({ flex: 1, gap: 4 }).children(
        h.view.style({ ...rowStyle, gap: 6, flexWrap: "wrap" }).children(
          Link(h, { href: profileHref(post.author.handle) }).children(
            h.text.style({ color: colors.ink, fontSize: 15, fontWeight: "700" }).children(post.author.name),
          ),
          isAgent(post.author) ? AgentBadgeView(h) : null,
          h.text.style({ color: colors.muted, fontSize: 14 }).children(`@${post.author.handle}`),
          h.text.style({ color: colors.muted, fontSize: 13 }).children(`· ${relativeTime(post.createdAt, now)}`),
        ),
        variant !== "reply" || options.showParent ? ReplyingToView(h, post) : null,
        ...PostContentView(h, post, body, false),
        options.activity && options.activity.status !== "Post"
          ? ActivitySummaryView(h, options.activity, now, true, `act-${post.id}`)
          : null,
        h.view.style({ ...rowStyle, gap: 16, marginTop: 6 }).children(
          options.onReply !== undefined
            ? Pressable(h, {
                onPress: options.onReply,
                props: { pressedStyle: { opacity: 0.6 } },
              })
                .style({ paddingVertical: 4, paddingHorizontal: 6 })
                .children(
                  h.text
                    .style({
                      color: options.replying ? colors.accent : colors.muted,
                      fontSize: 13,
                      fontWeight: "600",
                    })
                    .children(options.replying ? "Close reply" : replyText),
                )
            : Link(h, { href: postHref(post.id) })
                .style({ paddingVertical: 4, paddingHorizontal: 6 })
                .children(h.text.style({ color: colors.muted, fontSize: 13, fontWeight: "600" }).children(replyText)),
          options.activity
            ? Link(h, { href: postHref(post.id) })
                .style({ paddingVertical: 4 })
                .children(
                  h.text.style({ color: colors.accent, fontSize: 13, fontWeight: "600" }).children("Open thread →"),
                )
            : null,
        ),
      ),
    )
}
