import type { Html } from "@effect/ui/html";

import { reelsHref } from "../routes.ts";
import type { StoryGroup } from "../shared/stories.ts";
import { Avatar } from "./Avatar.ts";

export const StoriesRow = <M>(
  h: Html.H<M>,
  options: {
    readonly groups: ReadonlyArray<StoryGroup>;
    readonly onOpen: (handle: string) => M;
  },
) => {
  if (options.groups.length === 0) return null;
  return h.section
    .class("border-b border-border px-3 pt-3 pb-2")
    .attr("data-stories-row", "true")
    .attr("aria-label", "Stories")
    .children(
      h.div.class("mb-2 flex items-center justify-between px-1").children(
        h.h2.class("text-[13px] font-bold").children("Stories"),
        h.a.class("text-[13px] font-semibold text-accent hover:underline").attr("href", reelsHref).children("See all"),
      ),
      h.div.class("stories-scroller flex gap-3.5 overflow-x-auto px-1 pb-1").children(
        options.groups.map((group) => StoryAvatar(h, group, options.onOpen)),
      ),
    );
};

const StoryAvatar = <M>(
  h: Html.H<M>,
  group: StoryGroup,
  onOpen: (handle: string) => M,
) => {
  // Every group in the row has something unwatched: watched stories live in Reels.
  const count = group.items.length;
  return h.button
    .class("flex w-16 shrink-0 flex-col items-center gap-1 rounded-md py-0.5 text-center transition-opacity hover:opacity-90")
    .attrs({
      type: "button",
      "data-story-handle": group.author.handle,
      "data-story-unseen": "true",
      "aria-label": `@${group.author.handle}, ${count} new ${count === 1 ? "story" : "stories"}`,
    })
    .on("click", onOpen(group.author.handle))
    .children(
      h.span
        .class("rounded-full p-[2.5px]", "bg-gradient-to-tr from-accent to-[#f45d22]")
        .children(h.span.class("block rounded-full bg-background p-[2px]").children(Avatar(h, group.author, "story"))),
      h.span.class("w-full truncate text-[11px] leading-4 text-muted-foreground").children(`@${group.author.handle}`),
    );
};
