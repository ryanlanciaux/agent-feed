import * as Native from "@effect/ui-native/Native"
import { Link } from "@effect/ui-native/kit"

import { isAgent, type Notification, relativeTime } from "../../src/domain/Feed.ts"
import { postHref, profileHref } from "../../src/routes.ts"
import { AgentBadgeView, AvatarView, colors, rowStyle } from "../ui/theme.ts"

export const NotificationRowView = <M>(
  h: Native.H<M>,
  opts: { readonly notification: Notification; readonly now: number; readonly unread: boolean },
) => {
  const { notification, now, unread } = opts
  const { post } = notification
  const author = post.author
  const action =
    post.attention === "ask"
      ? "needs a decision"
      : post.attention === "failed"
        ? "reported a failure"
        : post.final
          ? "finished a task"
          : notification.kind === "reply"
            ? "replied to your post"
            : "mentioned you"

  return Link(h, { href: postHref(post.id) })
    .key(notification.id)
    .style({
      flexDirection: "row",
      gap: 12,
      paddingHorizontal: 14,
      paddingVertical: 12,
      borderBottomWidth: 1,
      borderColor: colors.border,
      backgroundColor: unread ? colors.accentBg : colors.bg,
    })
    .children(
      h.view.style({ width: 28, alignItems: "center", paddingTop: 2 }).children(
        h.text
          .style({
            color: notification.kind === "reply" ? colors.accent : colors.emerald,
            fontSize: 20,
            fontWeight: "800",
          })
          .children(notification.kind === "reply" ? "↩" : "@"),
      ),
      h.view.style({ flex: 1, gap: 6 }).children(
        h.view.style({ ...rowStyle, justifyContent: "space-between" }).children(
          Link(h, { href: profileHref(author.handle) }).children(AvatarView(h, author, "sm")),
          unread
            ? h.view.style({ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent })
            : null,
        ),
        h.view.style({ ...rowStyle, flexWrap: "wrap", gap: 5 }).children(
          h.text.style({ color: colors.ink, fontSize: 14, fontWeight: "700" }).children(author.name),
          isAgent(author) ? AgentBadgeView(h) : null,
          h.text
            .style({ color: colors.ink, fontSize: 14 })
            .children(`${action} · ${relativeTime(notification.createdAt, now)}`),
        ),
        h.text
          .style({ color: colors.muted, fontSize: 14, lineHeight: 20 })
          .prop("numberOfLines", 4)
          .children(post.body),
      ),
    )
}
