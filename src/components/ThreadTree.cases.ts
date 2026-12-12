import { Case } from "@effect/ui/testing";

import { FIXTURE_NOW, fixtureLayer, human, threadNode } from "../fixtures/feed.ts";
import { ThreadTree, type ThreadTreeProps } from "./ThreadTree.ts";

const base: ThreadTreeProps = { replies: threadNode.replies, fresh: [], user: human, now: FIXTURE_NOW, maxDepth: 3 };
const firstReply = threadNode.replies[0]!;
const deepest = firstReply.replies[0]!.replies[0]!.replies[0]!;

export const ThreadTreeCases = Case.make(ThreadTree, {
  chronological: { props: base, layer: fixtureLayer() },
  nested: { props: base, layer: fixtureLayer(), model: { flat: false, replyingTo: null, expanded: [] } },
  collapsedDeep: { props: { ...base, maxDepth: 1 }, layer: fixtureLayer(), model: { flat: false, replyingTo: null, expanded: [] } },
  expanded: { props: { ...base, maxDepth: 1 }, layer: fixtureLayer(), model: { flat: false, replyingTo: null, expanded: [firstReply.replies[0]!.post.id] } },
  replyingToNested: { props: base, layer: fixtureLayer(), model: { flat: false, replyingTo: deepest.post.id, expanded: [] } },
  freshReply: { props: { ...base, fresh: [threadNode.replies[1]!.post.id] }, layer: fixtureLayer() },
  empty: { props: { ...base, replies: [] }, layer: fixtureLayer() },
});
