import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { AgentsConfig } from "../src/shared/agents.ts";
import type { CreateExplainerRequest } from "../src/shared/explainer.ts";
import type { FeedClient, FeedPost } from "./client.ts";
import { annotations, readDiff } from "./diff.ts";
import { explainRequest } from "./walkthrough.ts";

function fixture(t: TestContext) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "feed-diff-")));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  git("init", "-q");
  const write = (path: string, text: string) => writeFileSync(join(cwd, path), text + "\n");
  write("main.ts", "const count = 1;");
  write("other.ts", "unrelated");
  write(".env.local", "sensitive");
  write("config.ts", "const password = 'hidden'");
  git("add", ".");
  write("main.ts", "const count = 2;");
  write("other.ts", "stray");
  return { cwd, git };
}

test("only named working tree hunks or explicitly requested staged changes are eligible", async t => {
  const { cwd, git } = fixture(t);
  const status = git("status", "--porcelain");
  const hunks = await readDiff(cwd, "this change", "I updated `main.ts`.");
  assert.deepEqual(hunks, [{ file: "main.ts", code: git("diff", "-U1", "--", "main.ts").split("+++ b/main.ts\n")[1] }]);
  assert.deepEqual(await readDiff(cwd, "this change", ""), []);
  assert.deepEqual(await readDiff(cwd, "staged diff for main.ts", ""), [{ file: "main.ts", code: "@@ -0,0 +1 @@\n+const count = 1;\n" }]);
  assert.deepEqual((await readDiff(cwd, "staged diff", "")).map(h => h.file), ["main.ts", "other.ts"]);
  assert.deepEqual(await readDiff(cwd, "unknown.ts", "main.ts"), []);
  assert.equal(git("status", "--porcelain"), status);
  assert.throws(() => annotations("// @change 2 Made up :: Missing", hunks));
  assert.throws(() => annotations("// @change 1 Leak :: password = 'hidden'", hunks));
});

test("standalone and combined requests publish exactly one grounded explainer each", async t => {
  const { cwd } = fixture(t);
  const old = process.env.FEED_PROJECTS_DIR;
  process.env.FEED_PROJECTS_DIR = cwd;
  t.after(() => {
    if (old === undefined) delete process.env.FEED_PROJECTS_DIR;
    else process.env.FEED_PROJECTS_DIR = old;
  });
  const cards: CreateExplainerRequest[] = [];
  const questions: string[] = [];
  let post = { id: "p", createdAt: "2026-01-01", parentId: null, rootId: "p", author: { handle: "user" }, body: "[demo] Diff overview" } as FeedPost;
  let ancestors: FeedPost[] = [];
  const client = {
    thread: async () => ({ ancestors, node: { post, replies: [] } }),
    catalog: async () => [{ name: "demo", path: cwd, aliases: [] }],
    createExplainer: async (card: CreateExplainerRequest) => cards.push(card),
    createPost: async (body: string) => questions.push(body),
  } as unknown as FeedClient;
  const explain = () => explainRequest(client, post, {} as AgentsConfig, 1000, async req => {
    assert.equal(req.confine, "read-only");
    assert.equal(req.cwd, cwd);
    assert.match(req.prompt, /Hunk 1 main.ts/);
    assert.doesNotMatch(req.prompt, /other.ts|stray|hidden/);
    const result = '// @title Count\n// @summary Double it\n// @change 1 Count :: Starts at two.'
      + (post.body.includes("diagram") || ancestors.length ? '\n// @view Old :: Before\nnode a "One"\n// @view New :: After\nnode b "Two" right of a' : "");
    return { ok: true, result, sessionId: null, error: "", code: 0, refused: false };
  });
  await explain();
  assert.match(questions[0]!, /which commit/);
  for (const combined of [false, true]) {
    post = { ...post, body: "[demo] Show me an annotated diff of main.ts" + (combined ? " and give me a diagram" : "") };
    await explain();
    const card = cards.at(-1)!;
    assert.equal(card.kind, combined ? "walkthrough" : "diff");
    assert.equal(card.steps?.length, combined ? 2 : undefined);
    assert.equal(card.parentId, "p");
    assert.equal(card.sections?.[0]?.body, "Starts at two.");
    assert.deepEqual(card.sections?.[0]?.files, ["main.ts"]);
    assert.match(card.sections![0]!.code!, /-const count = 1;\n\+const count = 2;/);
  }
  ancestors = [
    { ...post, body: "[demo] Show me an annotated diff of the main points of this change and give me a diagram." },
    { ...post, author: { ...post.author, handle: "dispatcher" }, body: questions[0]!, attention: "ask", id: "ask" },
  ];
  post = { ...post, parentId: "ask", id: "reply", body: "main.ts" };
  await explain();
  assert.equal(cards.at(-1)?.kind, "walkthrough");
  assert.equal(cards.at(-1)?.parentId, "reply");
  assert.equal(cards.length, 3);
  assert.equal(questions.length, 1);
});
