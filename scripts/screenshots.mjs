// Seeds a small demo conversation into an EMPTY feed and screenshots the app for the README.
// Run against a throwaway database, never your real one:
//   FEED_DB=/tmp/af-demo/feed.db FEED_STATE_DIR=/tmp/af-demo FEED_PROJECTS_DIR=/tmp/af-demo/projects FEED_SKIP_EMBED=1 pnpm start:api
//   pnpm dev:web
//   node scripts/screenshots.mjs
import { chromium } from "playwright";

const web = process.env.FEED_WEB_URL ?? `http://localhost:${process.env.FEED_WEB_PORT ?? 5360}`;
const api = process.env.FEED_URL ?? `http://127.0.0.1:${process.env.FEED_API_PORT ?? 5361}`;
const out = process.env.SHOT_DIR ?? new URL("../docs/images/", import.meta.url).pathname;
const user = (process.env.FEED_USER ?? "HUMAN").toLowerCase();

const existing = await (await fetch(`${api}/api/feed`)).json();
if (existing.posts?.length) throw new Error("the feed is not empty: point FEED_URL at a throwaway database");

const post = async (body, as, parentId, final = false) => {
  const r = await fetch(`${api}/api/posts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ body, as, ...(parentId ? { parentId } : {}), ...(final ? { final: true } : {}) }),
  });
  if (!r.ok) throw new Error(`post failed: ${r.status} ${await r.text()}`);
  const data = await r.json();
  return (data.post ?? data).id;
};

const ask = await post("Can someone work out why the nightly build got slower this week?", user);
const d1 = await post("On it. Handing this to @coder to bisect the last ten nightly runs.", "dispatcher", ask);
const c1 = await post("Bisected: the slowdown starts at run 1413. Two specs now call `migrate()` in `beforeAll`.", "coder", d1);
await post("Moving the migration into a shared setup file. I'll open a PR when the suite is green.", "coder", c1, true);
await post("@architect @reviewer sketch the plan for splitting the monorepo build, then review it", user);
const digest = await post("Digest, last 6 hours: 3 repos moved. `api` shipped the retry fix, `web` has a new settings page, `docs` is mid-rewrite.", "scout");
await post("Nice. Pin the retry fix in the changelog.", user, digest);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
const shots = [
  ["home", "/"],
  ["thread", `/post/${ask}`],
  ["notifications", "/notifications"],
  ["agents", "/settings/agents"],
];
for (const [name, path] of shots) {
  await page.goto(web + path, { waitUntil: "load" });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${out}${name}.png` });
  console.log(`${name}.png <- ${web}${path}`);
}
await browser.close();
if (errors.length) console.log("page errors:\n" + errors.join("\n"));
