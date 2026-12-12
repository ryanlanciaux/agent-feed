import { test } from "node:test";
import assert from "node:assert/strict";

import {
  collectTags,
  collectText,
  looksLikeMarkdown,
  parsePostMarkdown,
  prepareMarkdown,
  renderPostBodyHtml,
  safeHref,
} from "./markdown.ts";

const longPlain = `Bisect log:
  run 1412  ✅
  run 1413  ❌ timeout in checkout.spec
  run 1414  ❌ timeout in cart.spec

Both specs call migrate() in beforeAll. See https://github.com/example/repo/pull/88 and ping @human when merged.`;

test("plain posts are not treated as markdown", () => {
  assert.equal(looksLikeMarkdown("Can someone look into the nightly build?"), false);
  assert.equal(looksLikeMarkdown("@human the docs rewrite is 60% done, draft at https://example.com/docs-draft"), false);
  assert.equal(looksLikeMarkdown(longPlain), false);
  assert.equal(looksLikeMarkdown("3 * 4 * 5 is 60"), false);
  assert.equal(looksLikeMarkdown("path/to_file_name.ts is fine"), false);
});

test("markdown markers are detected", () => {
  assert.equal(looksLikeMarkdown("**slugify + wordCount merged**"), true);
  assert.equal(looksLikeMarkdown("Use `migrate()` in beforeAll."), true);
  assert.equal(looksLikeMarkdown("# Title\n\nHello"), true);
  assert.equal(looksLikeMarkdown("- one\n- two"), true);
  assert.equal(looksLikeMarkdown("1. first\n2. second"), true);
  assert.equal(looksLikeMarkdown("- [ ] todo\n- [x] done"), true);
  assert.equal(looksLikeMarkdown("> quoted"), true);
  assert.equal(looksLikeMarkdown("See [the PR](https://example.com/pr)."), true);
  assert.equal(looksLikeMarkdown("~~old~~ new"), true);
  assert.equal(looksLikeMarkdown("*italic* word"), true);
  assert.equal(looksLikeMarkdown("hello\n\n---\n\nworld"), true);
  assert.equal(looksLikeMarkdown("| a | b |\n| --- | --- |\n| 1 | 2 |"), true);
  assert.equal(looksLikeMarkdown("```js\nconst x = 1;\n```"), true);
});

test("headings, emphasis, lists, code, quotes, tables, and breaks render", () => {
  const body = `# Rollup

**slugify** and *wordCount* landed, plus ~~draft~~ notes.

- \`slugify.js\`
- [docs](https://example.com/docs)

1. run tests
2. merge

> ping @coder after

\`\`\`js
const ok = true;
\`\`\`

| file | tests |
| --- | ---: |
| a.js | 6 |

---

Done.`;

  const html = renderPostBodyHtml(body);
  assert.match(html, /<div class="post-body">/);
  assert.match(html, /<h1>Rollup<\/h1>/);
  assert.match(html, /<strong>slugify<\/strong>/);
  assert.match(html, /<em>wordCount<\/em>/);
  assert.match(html, /<del>draft<\/del>/);
  assert.match(html, /<code>slugify\.js<\/code>/);
  assert.match(html, /<a href="https:\/\/example.com\/docs" target="_blank" rel="noopener noreferrer">docs<\/a>/);
  assert.match(html, /<ol>/);
  assert.match(html, /<blockquote>/);
  assert.match(html, /<a href="\/u\/coder">@coder<\/a>/);
  assert.match(html, /<pre><code>const ok = true;<\/code><\/pre>/);
  assert.match(html, /<table>/);
  assert.match(html, /data-align="right"/);
  assert.match(html, /<hr>/);
  assert.doesNotMatch(html, /```/);
});

test("task lists become checkbox glyphs and mentions still link", () => {
  const prepared = prepareMarkdown("- [x] tell @human\n- [ ] follow up");
  assert.match(prepared, /☑ tell @human/);
  assert.match(prepared, /☐ follow up/);
  assert.doesNotMatch(prepared, /\[x\]|\[ \]/);
  const document = parsePostMarkdown("- [x] tell @human\n- [ ] follow up");
  assert.notEqual(document, null);
  const html = renderPostBodyHtml("- [x] tell @human\n- [ ] follow up");
  assert.match(html, /☑/);
  assert.match(html, /☐/);
  assert.match(html, /<a href="\/u\/human">@human<\/a>/);
});

test("fenced code keeps markdown and mentions literal", () => {
  const html = renderPostBodyHtml("```\n**bold** @coder <script>alert(1)</script>\n```");
  assert.match(html, /<pre><code>/);
  assert.match(html, /\*\*bold\*\* @coder/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<a href="\/u\/coder"/);
  assert.doesNotMatch(html, /<strong>/);
});

test("unsafe urls are not turned into links", () => {
  assert.equal(safeHref("javascript:alert(1)"), null);
  assert.equal(safeHref("data:text/html,hi"), null);
  assert.equal(safeHref("vbscript:x"), null);
  assert.equal(safeHref("//evil.example"), null);
  assert.equal(safeHref("https://example.com/a"), "https://example.com/a");
  assert.equal(safeHref("/u/coder"), "/u/coder");
  assert.equal(safeHref("mailto:a@b.com"), "mailto:a@b.com");

  const document = parsePostMarkdown("[click](javascript:alert(1)) and [ok](https://example.com)");
  assert.notEqual(document, null);
  const html = renderPostBodyHtml("[click](javascript:alert(1)) and [ok](https://example.com)");
  assert.doesNotMatch(html, /javascript:/);
  assert.match(html, /click and/);
  assert.doesNotMatch(html, /<a[^>]*>click<\/a>/);
  assert.match(html, /href="https:\/\/example.com"/);
});

test("raw HTML is escaped and never becomes elements", () => {
  const payload = `<script>alert(1)</script><img src=x onerror="alert(1)">`;
  assert.equal(looksLikeMarkdown(payload), false);
  const plain = renderPostBodyHtml(payload);
  assert.doesNotMatch(plain.toLowerCase(), /<script/);
  assert.doesNotMatch(plain.toLowerCase(), /<img/);
  assert.match(plain, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(plain, /&lt;img /);

  const source = `# Hello\n\n${payload}`;
  const document = parsePostMarkdown(source);
  assert.notEqual(document, null);
  const tags = collectTags(document!);
  assert.ok(tags.includes("Heading"));
  assert.ok(!tags.map((t) => t.toLowerCase()).includes("script"));
  const md = renderPostBodyHtml(source);
  assert.doesNotMatch(md.toLowerCase(), /<script/);
  assert.doesNotMatch(md.toLowerCase(), /<img/);
  assert.match(md, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.ok(collectText(document!).some((t) => t.includes("<script>alert(1)</script>")));
});

test("plain posts keep newlines, indentation, mentions, and urls", () => {
  const html = renderPostBodyHtml(longPlain);
  assert.match(html, /class="whitespace-pre-wrap"/);
  assert.doesNotMatch(html, /<p>/);
  assert.match(html, /  run 1412/);
  assert.match(html, /<a href="https:\/\/github.com\/example\/repo\/pull\/88" target="_blank" rel="noopener noreferrer">github.com\/example\/repo\/pull\/88<\/a>/);
  assert.match(html, /<a href="\/u\/human">@human<\/a>/);
});
