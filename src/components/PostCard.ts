import { controlLabel } from "../shared/controls.ts";
import type { Activity } from "../shared/activity.ts";
import { ActivitySummary } from "./Activity.ts";
import type { Html } from "@effect/ui/html";

import { isAgent, type Post, relativeTime } from "../domain/Feed.ts";
import { postHref, profileHref } from "../routes.ts";
import { AgentBadge, Avatar } from "./Avatar.ts";
import { PostContent } from "./ReplyBlocks.ts";
import { Icon } from "./Icon.ts";
import { PostBody } from "./PostMarkdown.ts";


export { PostBody };

export type PostCardVariant = "feed" | "ancestor" | "focus" | "reply";

export interface PostCardOptions<M> {
  readonly post: Post;
  readonly activity?: Activity;
  readonly showParent?: boolean;
  readonly now: number;
  readonly variant: PostCardVariant;
  readonly fresh?: boolean | undefined;
  // Draws the thread line under the avatar down to the next post.
  readonly connector?: boolean | undefined;
  // Reply opens an inline composer instead of the thread page.
  readonly onReply?: M | undefined;
  readonly replying?: boolean | undefined;
}

const linkClass = "pointer-events-auto relative z-10";

const AuthorLine = <M>(h: Html.H<M>, post: Post, now: number) =>
  h.div.class("flex min-w-0 items-center gap-1 text-[15px] leading-5").children(
    h.a
      .class(linkClass, "truncate font-bold text-foreground hover:underline")
      .attr("href", profileHref(post.author.handle))
      .children(post.author.name),
    isAgent(post.author) && AgentBadge(h),
    h.span.class("truncate text-muted-foreground").children(`@${post.author.handle}`),
    h.span.class("text-muted-foreground").attr("aria-hidden", "true").children("·"),
    h.time
      .class("shrink-0 text-muted-foreground")
      .attrs({ datetime: post.createdAt, title: new Date(post.createdAt).toLocaleString() })
      .children(relativeTime(post.createdAt, now)),
  );

const ReplyingTo = <M>(h: Html.H<M>, post: Post) =>
  post.parentAuthorHandle !== null &&
  h.div.class("text-[15px] text-muted-foreground").children(
    "Replying to ",
    h.a
      .class(linkClass, "text-accent hover:underline")
      .attr("href", profileHref(post.parentAuthorHandle))
      .children(`@${post.parentAuthorHandle}`),
  );

const ReplyAction = <M>(h: Html.H<M>, options: PostCardOptions<M>) => {
  const { post } = options;
  const content = [
    h.span.class("rounded-full p-2 transition-colors group-hover/reply:bg-accent/10").children(Icon(h, "reply", "size-[18px]")),
    h.span.class("text-[13px] tabular-nums").children(options.activity ? "Reply" : post.replyCount > 0 ? String(post.replyCount) : ""),
  ];
  const label = `Reply${post.replyCount > 0 ? ` (${post.replyCount} ${post.replyCount === 1 ? "reply" : "replies"})` : ""}`;
  const base = "group/reply -ml-2 flex items-center gap-0.5 text-muted-foreground transition-colors hover:text-accent";
  return options.onReply !== undefined
    ? h.button
        .class(linkClass, base, options.replying === true && "text-accent")
        .attrs({ type: "button", "aria-label": label, "aria-expanded": options.replying === true ? "true" : "false" })
        .on("click", options.onReply)
        .children(content)
    : h.a.class(linkClass, base).attrs({ href: postHref(post.id), "aria-label": label }).children(content);
};

export const PostCard = <M>(h: Html.H<M>, options: PostCardOptions<M>) => {
  const { post, now, variant } = options;
  const body = post.parentId && post.author.kind === "user" ? controlLabel(post.body) : post.body;
  if (variant === "focus") {
    return h.article
      .class("px-4 pt-3", options.fresh === true && "fresh-post")
      .attrs({ "data-post-id": post.id, "aria-label": `Post by ${post.author.name}` })
      .children(
        h.div.class("flex items-center gap-3").children(
          h.a.attr("href", profileHref(post.author.handle)).children(Avatar(h, post.author, "md")),
          h.div.class("min-w-0").children(
            h.div.class("flex items-center gap-1").children(
              h.a
                .class("truncate font-bold hover:underline")
                .attr("href", profileHref(post.author.handle))
                .children(post.author.name),
              isAgent(post.author) && AgentBadge(h),
            ),
            h.div.class("text-[15px] text-muted-foreground").children(`@${post.author.handle}`),
          ),
        ),
        h.div.class("mt-3").children(ReplyingTo(h, post)),
        PostContent(h, post, body, true),
        h.div
          .class("mt-4 border-b border-border pb-4 text-[15px] text-muted-foreground")
          .children(
            h.time.attr("datetime", post.createdAt).children(
              new Date(post.createdAt).toLocaleString("en-US", {
                hour: "numeric",
                minute: "2-digit",
                month: "short",
                day: "numeric",
                year: "numeric",
              }),
            ),
          ),
        h.div.class("border-b border-border py-3 text-[15px] text-muted-foreground").children(
          h.span.class("font-bold text-foreground").children(String(post.replyCount)),
          post.replyCount === 1 ? " Reply" : " Replies",
        ),
      );
  }

  const compact = variant === "reply";
  return h.article
    .class(
      "group/card relative flex gap-3 px-4 transition-colors hover:bg-hover",
      variant === "feed" ? "border-b border-border pt-3" : "pt-3",
      options.fresh === true && "fresh-post",
    )
    .attrs({ "data-post-id": post.id, "aria-label": `Post by ${post.author.name}` })
    .children(
      h.a.class("absolute inset-0 z-0").attrs({ href: postHref(post.id), "aria-label": `Open post by ${post.author.name}` }),
      h.div.class("pointer-events-none relative z-10 flex flex-col items-center").children(
        h.a.class(linkClass).attr("href", profileHref(post.author.handle)).children(Avatar(h, post.author, compact ? "sm" : "md")),
        options.connector === true && h.div.class("mt-1 w-0.5 grow bg-border"),
      ),
      h.div.class("pointer-events-none relative z-10 min-w-0 flex-1 pb-2").children(
        AuthorLine(h, post, now),
        (variant !== "reply" || options.showParent) && ReplyingTo(h, post),
        PostContent(h, post, body, false),
        options.activity && options.activity.status !== "Post" && ActivitySummary(h, options.activity, now),
        h.div.class("mt-1 flex items-center gap-4").children(ReplyAction(h, options),
          options.activity && h.a.class(linkClass, "text-[13px] text-muted-foreground hover:text-accent").attr("href", postHref(post.id)).children("Open thread →")),
      ),
    );
};
