import { Html } from "@effect/ui/html";
import { Case } from "@effect/ui/testing";
import { Schema } from "effect";

import { fixtureReels } from "../fixtures/feed.ts";
import { groupStories, type StoryGroup } from "../shared/stories.ts";
import { StoriesRow } from "./StoriesRow.ts";

const groups = groupStories(fixtureReels);

const StoriesRowDemo = Html.component({
  name: "StoriesRow",
  props: Schema.Struct({
    groups: Schema.Unknown,
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    h.div.class("mx-auto max-w-[600px] border-x border-border bg-background").children(
      StoriesRow(h, { groups: h.props.groups as typeof groups, onOpen: () => undefined as never }),
    ),
});

export const StoriesRowCases = Case.make(StoriesRowDemo, {
  unseen: { props: { groups } },
  // Everything watched: the row hides itself and the reels live only in Reels.
  allWatched: { props: { groups: [] as StoryGroup[] } },
});
