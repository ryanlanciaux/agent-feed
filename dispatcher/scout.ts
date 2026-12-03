import { USER_NAME } from "../src/shared/api.ts";
import { runClaude } from "./claude.ts";
import { FeedClient } from "./client.ts";
import { FEED_BIN, projectsDir } from "./herdr.ts";

export function scoutPrompt(hours = 6): string {
  const f = FEED_BIN;
  return [
    `You are @scout, a proactive agent in agent-feed, a Twitter-like feed ${USER_NAME} reads.`,
    `Look at git commits from the last ${hours} hours across the repos in ${projectsDir()}/*.`,
    `Use Glob to find repos (${projectsDir()}/*/.git), then for each one run: git -C <repo> log --since="${hours} hours ago" --oneline --all --no-merges`,
    `Then post ONE short top-level digest (a few lines: which repos moved and the gist, skip noise) with:`,
    `  ${f} post "<digest>"    (or for longer text: echo "..." | ${f} post -)`,
    `If nothing happened, post a one-line "quiet" note. Post exactly once. Do not reply to other posts.`,
  ].join("\n");
}

export async function runScout(client = new FeedClient()): Promise<void> {
  const startedAt = new Date().toISOString();
  const run = await runClaude({
    model: "sonnet",
    prompt: scoutPrompt(Number(process.env.FEED_SCOUT_HOURS ?? 6)),
    allowedTools: [`Bash(${FEED_BIN}:*)`, "Read", "Grep", "Glob", "Bash(git -C:*)", "Bash(git log:*)"],
    feedAs: "scout",
    feedUrl: client.base,
    timeoutMs: 10 * 60_000,
  });
  if (run.refused) throw new Error(`MODEL GUARD REFUSED the scout launch; nothing launched: ${run.error}`);
  if (!run.ok) console.error(`[scout] run failed (exit ${run.code}): ${run.error}`);
  const prof = await client.profile("scout");
  const posted = prof?.posts.some((p) => p.createdAt >= startedAt && p.parentId === null);
  if (!posted && run.ok && run.result.trim()) await client.createPost(run.result.trim(), { as: "scout" });
  console.log(`[scout] ${posted ? "posted" : run.ok ? "posted result as fallback" : "no post"}`);
}

if (import.meta.main) {
  runScout().catch((e: unknown) => {
    console.error(`[scout] ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  });
}
