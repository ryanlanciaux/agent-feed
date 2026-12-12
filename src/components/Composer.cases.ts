import { Case } from "@effect/ui/testing";

import { MAX_POST_LENGTH } from "../domain/Feed.ts";
import { fixtureLayer, pendingLayer, rootPost, human } from "../fixtures/feed.ts";
import { Composer, ComposerMessage, type ComposerProps } from "./Composer.ts";

const main: ComposerProps = {
  parentId: null,
  placeholder: "What's happening?",
  submitLabel: "Post",
  user: human,
  variant: "main",
  autoFocus: false,
};
const inline: ComposerProps = {
  parentId: rootPost.id,
  placeholder: "Reply to @human",
  submitLabel: "Reply",
  user: human,
  variant: "inline",
  autoFocus: true,
};

export const ComposerCases = Case.make(Composer, {
  empty: { props: main, layer: fixtureLayer() },
  drafting: { props: main, layer: fixtureLayer(), messages: [ComposerMessage.UpdatedBody({ body: "Shipping the thread view today. @dispatcher can you review?" })] },
  nearLimit: { props: main, layer: fixtureLayer(), model: { drafts: {}, project: "", answer: null, search: null, body: "x".repeat(MAX_POST_LENGTH - 40), posting: false, error: null } },
  overLimit: { props: main, layer: fixtureLayer(), model: { drafts: {}, project: "", answer: null, search: null, body: "x".repeat(MAX_POST_LENGTH + 12), posting: false, error: null } },
  posting: {
    props: main,
    layer: pendingLayer,
    messages: [ComposerMessage.UpdatedBody({ body: "Posting this one…" }), ComposerMessage.RequestedPost()],
  },
  failed: { props: main, layer: fixtureLayer(), model: { drafts: {}, project: "", answer: null, search: null, body: "Will this go through?", posting: false, error: "502 Bad Gateway" } },
  inlineReply: { props: inline, layer: fixtureLayer() },
});
