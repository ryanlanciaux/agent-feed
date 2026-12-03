import { test } from "node:test";
import assert from "node:assert/strict";
import { dispatcherPrompt } from "./core.ts";
import type { FeedPost } from "./client.ts";
import { aliasesForProject } from "../src/shared/ontology.ts";

const post = {
  id: "abc",
  authorId: "u",
  parentId: null,
  rootId: "abc",
  body: "what changed in acme lately?",
  createdAt: "2026-12-01T16:00:00.000Z",
  replyCount: 0,
  author: {
    id: "u",
    handle: "human",
    name: "HUMAN",
    kind: "user",
    avatar: "R",
    color: "#1d9bf0",
    bio: "",
    status: "idle",
    paneId: null,
    tabId: null,
    owned: false,
    model: null,
    createdAt: "2026-12-01T16:00:00.000Z",
  },
  parentAuthorHandle: null,
  final: false,
  mentions: [],
} as FeedPost;

test("dispatcherPrompt includes the project catalog, recall hits, and remember/recall commands", () => {
  const prompt = dispatcherPrompt(post, "▶ [abc] @human\n  what changed in acme lately?", undefined, {
    catalog: [
      {
        id: "project:acme.ai",
        name: "acme.ai",
        path: "/home/user/projects/acme.ai",
        summary: "Typography engine",
        lastCommit: "2026-11-30T12:00:00Z",
        aliases: aliasesForProject("acme.ai"),
      },
    ],
    recall: [
      {
        kind: "entity",
        id: "fact:1",
        score: 0.9,
        snippet: "Acme deploys on Railway",
        name: "Acme Railway",
        type: "fact",
      },
    ],
    project: {
      id: "project:acme.ai",
      name: "acme.ai",
      path: "/home/user/projects/acme.ai",
      summary: "Typography engine",
      aliases: aliasesForProject("acme.ai"),
    },
  });
  assert.match(prompt, /acme\.ai/);
  assert.match(prompt, /\/home\/user\/projects\/acme\.ai/);
  assert.match(prompt, /Railway/);
  assert.match(prompt, /feed recall/);
  assert.match(prompt, /feed remember/);
  assert.match(prompt, /Matched project for this post: acme\.ai/);
});
