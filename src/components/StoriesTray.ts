import { Component, Subscription, UiSchema } from "@effect/ui";
import { Html, HtmlSubscription } from "@effect/ui/html";
import { Effect, Layer, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";

import { GetReels } from "../queries/GetReels.ts";
import { MarkReelSeen } from "../queries/MarkReelSeen.ts";
import { findGroup, groupStories, isUnseen, storyId, withSeen, type StoryGroup, type StoryItem } from "../shared/stories.ts";
import { StoriesRow } from "./StoriesRow.ts";
import { StoriesViewer } from "./StoriesViewer.ts";

export const StoriesMessage = UiSchema.TaggedEnum({
  Opened: { handle: Schema.String },
  Closed: {},
  Next: {},
  Prev: {},
  ToggledMute: {},
  TouchStarted: { y: Schema.Number },
  TouchEnded: { y: Schema.Number },
});

type Reels = ReadonlyArray<StoryItem>;

const reelsOf = ($: { queries: { reels: AsyncResult.AsyncResult<{ reels: Reels }, unknown> } }): Reels =>
  AsyncResult.isSuccess($.queries.reels) ? $.queries.reels.value.reels : [];

/** The row: unseen on the server, and not already watched in this tab (the server event may still be in flight). */
const rowGroups = (reels: Reels, viewed: ReadonlyArray<string>): StoryGroup[] =>
  groupStories(reels, (item) => isUnseen(item) && !viewed.includes(storyId(item)));

/** The viewer plays exactly what the row held when it opened, so watched items don't vanish mid-view. */
const viewerGroups = (reels: Reels, queue: ReadonlyArray<string>): StoryGroup[] =>
  groupStories(reels, (item) => queue.includes(storyId(item)));

type Model = {
  openHandle: string | null;
  index: number;
  muted: boolean;
  viewed: ReadonlyArray<string>;
  queue: ReadonlyArray<string>;
  touchY: number | null;
};

const currentItem = (model: Pick<Model, "openHandle" | "index">, groups: ReadonlyArray<StoryGroup>): StoryItem | undefined =>
  model.openHandle ? findGroup(groups, model.openHandle)?.group.items[model.index] : undefined;

const advance = (model: Model, groups: ReadonlyArray<StoryGroup>, direction: 1 | -1): Model => {
  if (!model.openHandle) return model;
  const found = findGroup(groups, model.openHandle);
  if (!found) return { ...model, openHandle: null, index: 0, touchY: null };
  const nextIndex = model.index + direction;
  if (nextIndex >= 0 && nextIndex < found.group.items.length) return { ...model, index: nextIndex, touchY: null };
  const nextGroup = groups[found.index + direction];
  if (direction === 1 && nextGroup) return { ...model, openHandle: nextGroup.author.handle, index: 0, touchY: null };
  if (direction === -1 && nextGroup) {
    return { ...model, openHandle: nextGroup.author.handle, index: Math.max(0, nextGroup.items.length - 1), touchY: null };
  }
  if (direction === 1) return { ...model, openHandle: null, index: 0, touchY: null };
  return { ...model, touchY: null };
};

/** Moves the viewer and says which story just came on screen, if it is a new one. */
const stepFrom = (model: Model, reels: Reels, direction: 1 | -1) => {
  const groups = viewerGroups(reels, model.queue);
  const next = advance(model, groups, direction);
  const moved = next.openHandle !== model.openHandle || next.index !== model.index;
  const item = next.openHandle !== null && moved ? currentItem(next, groups) : undefined;
  return { next, mediaId: item ? storyId(item) : null };
};

export const StoriesTrayNoDeps = Html.component({
  name: "StoriesTray",
  props: Schema.Struct({}),
  model: Schema.Struct({
    openHandle: Schema.NullOr(Schema.String),
    index: Schema.Number,
    muted: Schema.Boolean,
    viewed: Schema.Array(Schema.String),
    queue: Schema.Array(Schema.String),
    touchY: Schema.NullOr(Schema.Number),
  }),
  message: StoriesMessage,
  queries: { reels: { query: GetReels, args: () => ({}) } },
}).make({
  init: () => ({ openHandle: null, index: 0, muted: true, viewed: [], queue: [], touchY: null }),
  update: {
    Opened: ($, { handle }) => {
      const reels = reelsOf($);
      const groups = rowGroups(reels, $.model.viewed);
      const found = findGroup(groups, handle);
      if (!found) return $.model;
      const queue = groups.flatMap((g) => g.items.map(storyId));
      const item = found.group.items[0]!;
      return $.evolve({
        openHandle: handle,
        index: 0,
        touchY: null,
        queue,
        viewed: withSeen($.model.viewed, storyId(item)),
      }).run(MarkReelSeen.make({ mediaId: storyId(item) }));
    },
    Closed: ($) => $.evolve({ openHandle: null, index: 0, touchY: null }),
    Next: ($) => {
      const { next, mediaId } = stepFrom($.model, reelsOf($), 1);
      const fields = { openHandle: next.openHandle, index: next.index, touchY: next.touchY };
      return mediaId === null
        ? $.evolve(fields)
        : $.evolve({ ...fields, viewed: withSeen($.model.viewed, mediaId) }).run(MarkReelSeen.make({ mediaId }));
    },
    Prev: ($) => {
      const { next, mediaId } = stepFrom($.model, reelsOf($), -1);
      const fields = { openHandle: next.openHandle, index: next.index, touchY: next.touchY };
      return mediaId === null
        ? $.evolve(fields)
        : $.evolve({ ...fields, viewed: withSeen($.model.viewed, mediaId) }).run(MarkReelSeen.make({ mediaId }));
    },
    ToggledMute: ($) => $.evolve({ muted: !$.model.muted }),
    TouchStarted: ($, { y }) => $.evolve({ touchY: y }),
    TouchEnded: ($, { y }) => {
      const start = $.model.touchY;
      if (start != null && y - start > 72 && $.model.openHandle) {
        return $.evolve({ openHandle: null, index: 0, touchY: null });
      }
      return $.evolve({ touchY: null });
    },
  },
  subscriptions: ($) => {
    const { model } = $;
    const groups = viewerGroups(reelsOf($), model.queue);
    const item = currentItem(model, groups);
    const durationMs = item?.media.durationMs && item.media.durationMs > 0 ? item.media.durationMs : 15_000;
    return [
      model.openHandle !== null &&
        HtmlSubscription.onDocument("keydown", ({ key }) =>
          key === "Escape"
            ? StoriesMessage.Closed()
            : key === "ArrowRight"
              ? StoriesMessage.Next()
              : key === "ArrowLeft"
                ? StoriesMessage.Prev()
                : undefined,
        ),
      model.openHandle !== null &&
        item &&
        Subscription.make("story-advance", `${model.openHandle}:${model.index}:${durationMs}`, () =>
          Stream.fromEffect(Effect.sleep(`${durationMs} millis`).pipe(Effect.as(StoriesMessage.Next()))),
        ),
    ];
  },
  view: (h, model) => {
    const reels = AsyncResult.isSuccess(h.queries.reels) ? h.queries.reels.value.reels : [];
    return h.div.children(
      StoriesRow(h, { groups: rowGroups(reels, model.viewed), onOpen: (handle) => StoriesMessage.Opened({ handle }) }),
      model.openHandle !== null &&
        StoriesViewer(h, {
          groups: viewerGroups(reels, model.queue),
          handle: model.openHandle,
          index: model.index,
          muted: model.muted,
          onClose: StoriesMessage.Closed(),
          onNext: StoriesMessage.Next(),
          onPrev: StoriesMessage.Prev(),
          onToggleMute: StoriesMessage.ToggledMute(),
          onTouchStart: (y) => StoriesMessage.TouchStarted({ y }),
          onTouchEnd: (y) => StoriesMessage.TouchEnded({ y }),
        }),
    );
  },
});

export const StoriesTray = StoriesTrayNoDeps.pipe(Component.provide(Layer.mergeAll(GetReels.layer, MarkReelSeen.layer)));
