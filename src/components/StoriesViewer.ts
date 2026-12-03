import type { Html } from "@effect/ui/html";

import { profileHref } from "../routes.ts";
import type { StoryGroup, StoryItem } from "../shared/stories.ts";
import { Avatar } from "./Avatar.ts";
import { ReferenceChip } from "./ReelMedia.ts";

export const StoriesViewer = <M>(
  h: Html.H<M>,
  options: {
    readonly groups: ReadonlyArray<StoryGroup>;
    readonly handle: string;
    readonly index: number;
    readonly muted: boolean;
    readonly onClose: M;
    readonly onNext: M;
    readonly onPrev: M;
    readonly onToggleMute: M;
    readonly onTouchStart: (y: number) => M;
    readonly onTouchEnd: (y: number) => M;
  },
) => {
  const groupIndex = options.groups.findIndex((g) => g.author.handle === options.handle);
  const group = groupIndex >= 0 ? options.groups[groupIndex] : undefined;
  const item = group?.items[options.index];
  if (!group || !item) return null;
  const media = item.media;
  const durationMs = media.durationMs && media.durationMs > 0 ? media.durationMs : 15_000;
  return h.div
    .class("fixed inset-0 z-50 flex items-center justify-center bg-black/95 text-white")
    .attrs({ role: "dialog", "aria-modal": "true", "aria-label": `Story by @${group.author.handle}`, "data-stories-viewer": "true" })
    .children(
      h.div
        .class("relative flex h-full w-full max-w-[min(100%,calc(100dvh*9/16))] flex-col bg-black")
        .attr("data-story-stage", "true")
        .on("pointerdown", ({ y }) => options.onTouchStart(y))
        .on("pointerup", ({ y }) => options.onTouchEnd(y))
        .children(
          h.div.class("pointer-events-none absolute inset-x-0 top-0 z-30 bg-gradient-to-b from-black/70 to-transparent px-3 pt-3 pb-10").children(
            h.div
              .class("mb-3 flex gap-1")
              .attr("aria-hidden", "true")
              .children(
                group.items.map((entry, i) =>
                  h.div.class("h-[2px] min-w-0 flex-1 overflow-hidden rounded-full bg-white/30").children(
                    h.span
                      .class("story-progress-fill block h-full w-full bg-white")
                      .attr("data-state", i < options.index ? "done" : i === options.index ? "active" : "pending")
                      .style(i === options.index ? { animationDuration: `${durationMs}ms` } : {}),
                  ),
                ),
              ),
            h.div.class("pointer-events-auto flex items-center gap-2").children(
              h.a.attr("href", profileHref(group.author.handle)).children(Avatar(h, group.author, "sm")),
              h.a.class("truncate font-bold hover:underline").attr("href", profileHref(group.author.handle)).children(group.author.name),
              h.span.class("truncate text-white/70").children(`@${group.author.handle}`),
              h.span.class("ml-auto" /* spacer */),
              h.button
                .class("flex size-8 items-center justify-center rounded-full text-xl leading-none hover:bg-white/10")
                .attrs({ type: "button", "aria-label": "Close" })
                .on("click", options.onClose)
                .children("×"),
            ),
          ),
          h.video
            .class("h-full w-full object-cover")
            .attrs({
              src: media.url,
              loop: "false",
              playsinline: "true",
              autoplay: "true",
              preload: "auto",
              "data-reel-player": media.id,
              "aria-label": media.caption || `Story by @${group.author.handle}`,
              ...(options.muted ? { muted: "true" } : {}),
            })
            .prop("muted", options.muted)
            .prop("autoplay", true)
            .prop("playsInline", true)
            .prop("loop", false),
          h.button
            .class("absolute inset-y-0 left-0 z-20 w-1/4 cursor-w-resize bg-transparent")
            .attrs({ type: "button", "aria-label": "Previous story" })
            .on("click", options.onPrev),
          h.button
            .class("absolute inset-y-0 left-1/4 z-20 w-1/2 cursor-pointer bg-transparent")
            .attrs({ type: "button", "aria-label": options.muted ? "Unmute" : "Mute" })
            .on("click", options.onToggleMute),
          h.button
            .class("absolute inset-y-0 right-0 z-20 w-1/4 cursor-e-resize bg-transparent")
            .attrs({ type: "button", "aria-label": "Next story" })
            .on("click", options.onNext),
          h.div.class("pointer-events-none absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black/80 via-black/30 to-transparent px-4 pb-6 pt-16").children(
            media.caption ? h.p.class("mb-3 text-[15px] leading-5 text-pretty").children(media.caption) : null,
            h.div.class("pointer-events-auto").children(ReferenceChip(h, media, item.post.id)),
          ),
          options.muted &&
            h.span
              .class("pointer-events-none absolute right-3 top-16 z-30 rounded-full bg-black/60 px-2 py-1 text-[11px] font-semibold")
              .children("tap to unmute"),
        ),
    );
};

export type { StoryGroup, StoryItem };
