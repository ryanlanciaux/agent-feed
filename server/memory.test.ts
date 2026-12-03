import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

import { Schema } from "effect";
import { FeedDb } from "./db.ts";
import { stubEmbed } from "./embed.ts";
import { Memory } from "./memory.ts";
import { scanProjects, toCatalog } from "./seed.ts";
import {
  RememberRequest,
  aliasesForProject,
  matchProject,
  parseLinkFlag,
} from "../src/shared/ontology.ts";

function open(): { db: FeedDb; memory: Memory; close: () => void } {
  const db = new FeedDb(":memory:");
  const memory = new Memory(db.db);
  return { db, memory, close: () => db.close() };
}

function initRepo(root: string, name: string, readme: string, extra?: { pkg?: Record<string, unknown> }): string {
  const path = join(root, name);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, "README.md"), readme);
  if (extra?.pkg) writeFileSync(join(path, "package.json"), JSON.stringify(extra.pkg));
  execFileSync("git", ["init"], { cwd: path, stdio: "ignore" });
  execFileSync("git", ["-c", "user.email=test@test", "-c", "user.name=Test", "add", "."], { cwd: path, stdio: "ignore" });
  execFileSync("git", ["-c", "user.email=test@test", "-c", "user.name=Test", "commit", "-m", "init"], { cwd: path, stdio: "ignore" });
  return path;
}

test("RememberRequest schema rejects bad types and accepts a fact with a link", () => {
  assert.throws(() => Schema.decodeUnknownSync(RememberRequest)({ type: "repo", name: "x", summary: "y" }));
  const ok = Schema.decodeUnknownSync(RememberRequest)({
    type: "fact",
    name: "Acme Railway",
    summary: "Acme deploys on Railway",
    links: [{ rel: "about", entity: "project:acme.ai" }],
  });
  assert.equal(ok.type, "fact");
  assert.equal(parseLinkFlag("about:project:acme.ai").entity, "project:acme.ai");
  assert.throws(() => parseLinkFlag("owns:acme"));
});

test("matchProject maps 'acme' to acme.ai and not a sibling studio repo", () => {
  const projects = toCatalog([
    { name: "acme.ai", path: "/home/user/projects/acme.ai", summary: "apps", lastCommit: "2026-12-01T00:00:00Z", aliases: aliasesForProject("acme.ai") },
    { name: "acme-mobile-studio", path: "/home/user/projects/acme-mobile-studio", summary: "mobile", lastCommit: "2026-12-01T00:00:00Z", aliases: aliasesForProject("acme-mobile-studio") },
  ]);
  assert.equal(matchProject("what changed in acme lately?", projects)?.name, "acme.ai");
  assert.equal(matchProject("look at acme-mobile-studio", projects)?.name, "acme-mobile-studio");
  assert.equal(matchProject("what's the weather?", projects), null);
  assert.ok(aliasesForProject("acme.ai").includes("acme"));
  assert.ok(!aliasesForProject("acme-mobile-studio").includes("acme"));
});

test("scanProjects seeds git repos and skips second-brain", () => {
  const root = mkdtempSync(join(tmpdir(), "feed-projects-"));
  initRepo(root, "acme.ai", "# Acme\n\nThe Acme typography engine deploys on Railway.\n");
  initRepo(root, "second-brain", "# Secret\n\nShould never be indexed.\n");
  mkdirSync(join(root, "not-a-repo"), { recursive: true });
  writeFileSync(join(root, "not-a-repo", "README.md"), "no git here");
  const scanned = scanProjects(root);
  assert.deepEqual(scanned.map((p) => p.name), ["acme.ai"]);
  assert.match(scanned[0]!.summary, /typography engine/i);
  assert.ok(scanned[0]!.lastCommit);
  const { memory, close } = open();
  try {
    const catalog = memory.seedProjects(scanned);
    assert.equal(catalog.length, 1);
    assert.equal(memory.entity("project:acme.ai")?.name, "acme.ai");
    assert.equal(memory.list("project").length, 1);
  } finally {
    close();
  }
});

test("recall ranks a remembered fact and a matching post over unrelated text", async () => {
  const { db, memory, close } = open();
  try {
    memory.seedProjects([
      { name: "acme.ai", path: "/home/user/projects/acme.ai", summary: "Typography and layout engine", lastCommit: "2026-12-01T00:00:00Z", aliases: aliasesForProject("acme.ai") },
    ]);
    memory.seedAgents({
      maxConcurrent: 3,
      agents: [
        {
          handle: "architect",
          name: "Architect",
          avatar: "A",
          color: "#000",
          kind: "claude",
          model: "opus",
          role: "Design",
          cwd: "~/projects",
          enabled: true,
          routable: true,
        },
      ],
    } as import("../src/shared/agents.ts").AgentsConfig);
    const fact = memory.remember({
      type: "fact",
      name: "Acme Railway",
      summary: "Acme deploys on Railway from ~/projects/acme.ai",
      links: [{ rel: "about", entity: "project:acme.ai" }],
    });
    assert.equal(fact.links[0]?.entity.id, "project:acme.ai");
    const post = db.createPost({ body: "Ship notes: the acme typography release hit Railway today.", as: "human" }).post;
    db.createPost({ body: "What's for dinner? Pizza is fine.", as: "human" });
    memory.indexPost(post.id, post.body);
    const pizza = db.feed(null, 5).find((p) => p.body.includes("Pizza"))!;
    memory.indexPost(pizza.id, pizza.body);
    const count = await memory.embedPending(async (texts) => stubEmbed(texts), 50);
    assert.ok(count >= 2);
    const hits = memory.recallHybrid("where does acme deploy?", 8, stubEmbed);
    const ids = hits.map((h) => h.id);
    assert.ok(ids.includes(fact.id) || ids.includes("project:acme.ai"), `expected fact or project in ${ids.join(", ")}`);
    const top = hits.slice(0, 3).map((h) => h.name ?? h.id).join(" ");
    assert.match(top, /acme|Railway|typography/i);
    assert.ok(!hits.slice(0, 2).some((h) => h.snippet.includes("Pizza")));
  } finally {
    close();
  }
});
