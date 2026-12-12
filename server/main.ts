import { resolve } from "node:path";
import { createFeedApp } from "./app.ts";

const repo = resolve(import.meta.dirname, "..");
const port = Number(process.env.FEED_API_PORT ?? 5361);
const host = process.env.FEED_API_HOST ?? "127.0.0.1";
const dbPath = process.env.FEED_DB ?? resolve(repo, "data/feed.db");

const app = createFeedApp({ dbPath, ...(process.env.FEED_DEMO === "1" ? { memoryJobs: false } : {}) });
app.server.listen(port, host, () => {
  console.log(`[api] listening on http://${host}:${port} db=${dbPath}`);
});

const stop = () => {
  console.log("[api] shutting down");
  void app.close().then(() => process.exit(0));
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
