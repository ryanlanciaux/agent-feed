import { Html } from "@effect/ui/html";
import { Case } from "@effect/ui/testing";
import { Schema } from "effect";

import { fixtureReels } from "../fixtures/feed.ts";
import { groupStories } from "../shared/stories.ts";
import { StoriesViewer } from "./StoriesViewer.ts";

const groups = groupStories(fixtureReels);

const StoriesViewerDemo = Html.component({
  name: "StoriesViewer",
  props: Schema.Struct({
    handle: Schema.String,
    index: Schema.Number,
    muted: Schema.Boolean,
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    h.div.class("relative h-[640px] w-[360px] overflow-hidden bg-black").children(
      StoriesViewer(h, {
        groups,
        handle: h.props.handle,
        index: h.props.index,
        muted: h.props.muted,
        onClose: undefined as never,
        onNext: undefined as never,
        onPrev: undefined as never,
        onToggleMute: undefined as never,
        onTouchStart: () => undefined as never,
        onTouchEnd: () => undefined as never,
      }),
    ),
});

export const StoriesViewerCases = Case.make(StoriesViewerDemo, {
  firstMuted: { props: { handle: "ci-sleuth", index: 1, muted: true } },
  secondUnmuted: { props: { handle: "ci-sleuth", index: 1, muted: false } },
  nextAgent: { props: { handle: "scout", index: 0, muted: true } },
  cardChip: { props: { handle: "ci-sleuth", index: 0, muted: true } },
});
