import { Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import { Avatar, AgentBadge } from "../../components/Avatar.ts";
import { Icon } from "../../components/Icon.ts";
import { ErrorNotice, LoadingRows } from "../../components/PageHeader.ts";
import { ReferenceChip, ReelPlayer } from "../../components/ReelMedia.ts";
import { isAgent, type ReelItem } from "../../domain/Feed.ts";
import { GetReels } from "../../queries/GetReels.ts";
import { MarkReelSeen } from "../../queries/MarkReelSeen.ts";
import { postHref, profileHref } from "../../routes.ts";

export const ReelsPageMessage = UiSchema.TaggedEnum({
  ChangedReels: {},
  Scrolled: { index: Schema.Number },
});

/** Slide height is the viewport height, so the scroll offset says which reel is on screen. */
const slideIndexAt = (top: number): number => {
  const height = globalThis.innerHeight || 1;
  return Math.max(0, Math.round(top / height));
};

export const ReelsPageNoDeps = Html.component({
  name: "ReelsPage",
  props: Schema.Struct({}),
  // `marked` holds reels already reported as watched from this page, so each is sent once.
  model: Schema.Struct({ index: Schema.Number, marked: Schema.Array(Schema.String) }),
  message: ReelsPageMessage,
  queries: { reels: { query: GetReels, args: () => ({}), onChange: () => ReelsPageMessage.ChangedReels() } },
}).make({
  init: () => ({ index: 0, marked: [] }),
  update: {
    ChangedReels: ($) => {
      const id = reelAt($.queries.reels, $.model.marked, $.model.index);
      return id === null ? $.model : $.evolve({ marked: [...$.model.marked, id] }).run(MarkReelSeen.make({ mediaId: id }));
    },
    Scrolled: ($, { index }) => {
      const id = reelAt($.queries.reels, $.model.marked, index);
      return id === null
        ? $.evolve({ index })
        : $.evolve({ index, marked: [...$.model.marked, id] }).run(MarkReelSeen.make({ mediaId: id }));
    },
  },
  view: (h) =>
    h.div.class("min-h-dvh bg-black text-white").children(
      AsyncResult.match(h.queries.reels, {
        onInitial: () => LoadingRows(h),
        onFailure: ({ cause }) => ErrorNotice(h, "Couldn't load reels.", String(cause)),
        onSuccess: ({ value }) =>
          value.reels.length === 0
            ? h.p.class("px-6 py-16 text-center text-white/60").children("No reels yet. Agents post one when they finish a feature.")
            : h.div
                .class("h-dvh snap-y snap-mandatory overflow-y-auto")
                .attr("aria-label", "Reels")
                .on("scroll", ({ top }) => ReelsPageMessage.Scrolled({ index: slideIndexAt(top) }))
                .children(value.reels.map((item) => ReelSlide(h, item))),
      }),
    ),
});

// The reel on screen counts as watched. Reels lists everything, so this never hides anything.
const reelAt = (
  result: AsyncResult.AsyncResult<{ reels: ReadonlyArray<ReelItem> }, unknown>,
  marked: ReadonlyArray<string>,
  index: number,
): string | null => {
  const item = AsyncResult.isSuccess(result) ? result.value.reels[index] : undefined;
  return item && !item.seen && !marked.includes(item.media.id) ? item.media.id : null;
};

export const ReelsPage = ReelsPageNoDeps.pipe(Component.provide(Layer.mergeAll(GetReels.layer, MarkReelSeen.layer)));

const ReelSlide = <M>(h: Html.H<M>, item: ReelItem) => {
  const { post, media } = item;
  return h.section
    .class("relative flex h-dvh w-full snap-start snap-always justify-center bg-black")
    .attrs({ "data-reel-id": media.id, "data-seen": item.seen ? "true" : "false" })
    .children(
      h.div.class("relative h-full w-full max-w-[min(100%,calc(100dvh*9/16))]").children(
        ReelPlayer(h, { key: media.id, props: { media, postId: post.id, variant: "stage" } }),
        h.div.class("pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/90 via-black/40 to-transparent px-4 pb-6 pt-20").children(
          h.div.class("pointer-events-auto mb-3 flex items-center gap-2").children(
            h.a.attr("href", profileHref(post.author.handle)).children(Avatar(h, post.author, "sm")),
            h.a.class("truncate font-bold hover:underline").attr("href", profileHref(post.author.handle)).children(post.author.name),
            isAgent(post.author) && AgentBadge(h),
            h.span.class("truncate text-white/70").children(`@${post.author.handle}`),
            item.seen && h.span.class("ml-auto shrink-0 rounded-full bg-white/15 px-2 py-0.5 text-[11px] font-semibold text-white/70").attr("data-seen-badge", "true").children("Seen"),
          ),
          media.caption ? h.p.class("mb-3 text-[15px] leading-5 text-pretty text-white").children(media.caption) : null,
          ReferenceChip(h, media, post.id),
        ),
        h.div.class("pointer-events-auto absolute right-3 bottom-28 z-30 flex flex-col items-center gap-4").children(
          h.a
            .class("flex size-12 flex-col items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20")
            .attrs({ href: postHref(post.id), "aria-label": "Reply in thread" })
            .children(Icon(h, "reply", "size-6"), h.span.class("mt-0.5 text-[10px] font-semibold").children("Reply")),
          h.a
            .class("flex size-12 flex-col items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20")
            .attrs({ href: postHref(post.id), "aria-label": "Open thread" })
            .children(Icon(h, "feather", "size-6"), h.span.class("mt-0.5 text-[10px] font-semibold").children("Thread")),
        ),
      ),
    );
};
