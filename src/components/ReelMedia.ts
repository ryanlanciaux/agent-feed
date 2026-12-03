import { Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";

import type { Media, Post } from "../domain/Feed.ts";
import { postHref } from "../routes.ts";

export const referenceHref = (media: Media, postId: string): string => media.cardUrl ?? postHref(postId);

export const referenceLabel = (media: Media): string => {
  if (media.cardId) return `Card ${media.cardId} on the board`;
  if (media.cardUrl && /4317/.test(media.cardUrl)) return media.cardUrl.replace(/^https?:\/\//, "");
  return "Open thread";
};

export const ReferenceChip = <M>(h: Html.H<M>, media: Media, postId: string, className = "") =>
  h.a
    .class(
      "pointer-events-auto inline-flex max-w-full items-center gap-2 rounded-full bg-white/90 px-3 py-1.5 text-[13px] font-semibold text-black shadow-md backdrop-blur hover:bg-white",
      className,
    )
    .attrs({ href: referenceHref(media, postId), ...(media.cardUrl && !media.cardUrl.includes("/post/") ? { target: "_blank", rel: "noopener noreferrer" } : {}) })
    .children(
      h.span.attr("aria-hidden", "true").children("↗"),
      h.span.class("truncate").children(referenceLabel(media)),
    );

export const REEL_PLAYER_ATTR = "data-reel-player";

const VISIBLE_RATIO = 0.6;

let observer: IntersectionObserver | null = null;

const playIfVisible = (video: HTMLVideoElement): void => {
  const ratio = video.getBoundingClientRect().height
    ? intersectionHint(video)
    : 0;
  if (!document.hidden && ratio >= VISIBLE_RATIO) void video.play().catch(() => {});
  else video.pause();
};

const intersectionHint = (el: Element): number => {
  const r = el.getBoundingClientRect();
  const vh = window.innerHeight || document.documentElement.clientHeight;
  const vw = window.innerWidth || document.documentElement.clientWidth;
  const visibleH = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
  const visibleW = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
  const area = r.width * r.height;
  return area <= 0 ? 0 : (visibleH * visibleW) / area;
};

/** Only the reel mostly on screen plays. Offscreen and hidden-tab videos pause. */
export const ensureReelObserver = (): void => {
  if (typeof IntersectionObserver === "undefined" || typeof document === "undefined") return;
  if (observer) return;
  observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!(entry.target instanceof HTMLVideoElement)) continue;
        if (!document.hidden && entry.isIntersecting && entry.intersectionRatio >= VISIBLE_RATIO) {
          void entry.target.play().catch(() => {});
        } else {
          entry.target.pause();
        }
      }
    },
    { threshold: [0, 0.25, 0.6, 0.9, 1] },
  );
  const attach = (root: ParentNode): void => {
    for (const node of root.querySelectorAll(`video[${REEL_PLAYER_ATTR}]`)) {
      if (node instanceof HTMLVideoElement) observer!.observe(node);
    }
  };
  const mo = new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node instanceof HTMLVideoElement && node.hasAttribute(REEL_PLAYER_ATTR)) observer!.observe(node);
        else if (node instanceof Element) attach(node);
      }
      for (const node of m.removedNodes) {
        if (node instanceof HTMLVideoElement) observer!.unobserve(node);
        else if (node instanceof Element) {
          for (const video of node.querySelectorAll("video")) observer!.unobserve(video);
        }
      }
    }
  });
  mo.observe(document.documentElement, { childList: true, subtree: true });
  attach(document);
  document.addEventListener("visibilitychange", () => {
    for (const node of document.querySelectorAll(`video[${REEL_PLAYER_ATTR}]`)) {
      if (node instanceof HTMLVideoElement) playIfVisible(node);
    }
  });
};

if (typeof document !== "undefined") ensureReelObserver();

export const PlayerMessage = UiSchema.TaggedEnum({
  ToggledMute: {},
});

export const ReelPlayer = Html.component({
  name: "ReelPlayer",
  props: Schema.Struct({
    media: Schema.Unknown,
    postId: Schema.String,
    variant: Schema.Literals(["inline", "stage"]),
  }),
  model: Schema.Struct({ muted: Schema.Boolean }),
  message: PlayerMessage,
}).make({
  init: () => ({ muted: true }),
  update: {
    ToggledMute: ($) => $.evolve({ muted: !$.model.muted }),
  },
  view: (h, model) => {
    const props = h.props;
    const media = props.media as Media;
    const stage = props.variant === "stage";
    return h.div
      .class("relative overflow-hidden bg-black", stage ? "h-full w-full" : "pointer-events-auto relative z-10 mt-3 max-h-[520px] max-w-[290px] rounded-2xl")
      .style({ aspectRatio: stage ? "auto" : "9 / 16" })
      .children(
        h.video
          .class("h-full w-full object-cover", stage ? "cursor-pointer" : "pointer-events-auto relative z-10 cursor-pointer")
          .attrs({
            src: media.url,
            loop: "true",
            playsinline: "true",
            preload: "metadata",
            [REEL_PLAYER_ATTR]: media.id,
            "aria-label": media.caption || "Reel",
            ...(model.muted ? { muted: "true" } : {}),
          })
          .prop("muted", model.muted)
          .prop("loop", true)
          .prop("playsInline", true)
          .on("click", PlayerMessage.ToggledMute()),
        !stage &&
          h.div.class("pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/80 to-transparent p-3").children(
            media.caption && h.p.class("pointer-events-none mb-2 text-[13px] font-medium text-white").children(media.caption),
            ReferenceChip(h, media, props.postId),
          ),
        model.muted &&
          h.span
            .class("pointer-events-none absolute right-3 top-3 z-20 rounded-full bg-black/60 px-2 py-1 text-[11px] font-semibold text-white")
            .children("tap to unmute"),
      );
  },
});

export const firstReel = (post: Post): Media | undefined => post.media?.find((m) => m.kind === "reel" || m.kind === "video");
