import type { Html } from "@effect/ui/html";

import { type Notification, relativeTime } from "../domain/Feed.ts";
import { postHref, profileHref } from "../routes.ts";
import { AgentBadge, Avatar } from "./Avatar.ts";
import { Icon } from "./Icon.ts";
import { PostBody } from "./PostCard.ts";

export interface NotificationRowOptions {
  readonly notification: Notification;
  readonly now: number;
  readonly unread: boolean;
}

export const NotificationRow = <M>(h: Html.H<M>, { notification, now, unread }: NotificationRowOptions) => {
  const { post } = notification;
  const author = post.author;
  const action = post.attention === "ask" ? "needs a decision" : post.attention === "failed" ? "reported a failure" : post.final ? "finished a task" : notification.kind === "reply" ? "replied to your post" : "mentioned you";
  return h.article
    .class(
      "relative flex gap-3 border-b border-border px-4 py-3 transition-colors hover:bg-hover",
      unread && "notification-unread bg-accent/[0.06]",
    )
    .attrs({ "data-notification-id": notification.id, "aria-label": `${author.name} ${action}${unread ? ", unread" : ""}` })
    .children(
      h.a.class("absolute inset-0 z-0").attrs({ href: postHref(post.id), "aria-label": `Open ${author.name}'s post` }),
      h.div
        .class("pointer-events-none relative z-10 flex w-10 shrink-0 justify-end pt-1", notification.kind === "reply" ? "text-accent" : "text-[#00ba7c]")
        .children(
          notification.kind === "reply" ? Icon(h, "reply", "size-7") : h.span.class("text-[26px] leading-7 font-bold").children("@"),
        ),
      h.div.class("pointer-events-none relative z-10 min-w-0 flex-1").children(
        h.div.class("flex items-center gap-2").children(
          h.a.class("pointer-events-auto").attr("href", profileHref(author.handle)).children(Avatar(h, author, "sm")),
          unread && h.span.class("ml-auto size-2 rounded-full bg-accent").attrs({ role: "img", "aria-label": "unread" }),
        ),
        h.p.class("mt-2 text-[15px] leading-5").children(
          h.a.class("pointer-events-auto font-bold hover:underline").attr("href", profileHref(author.handle)).children(author.name),
          author.kind === "agent" && h.span.class("mx-1 align-middle").children(AgentBadge(h)),
          ` ${action} `,
          h.span.class("text-muted-foreground").children(`· ${relativeTime(notification.createdAt, now)}`),
        ),
        PostBody(h, post.body, "mt-1 line-clamp-4 text-[15px] leading-5 text-muted-foreground"),
      ),
    );
};
