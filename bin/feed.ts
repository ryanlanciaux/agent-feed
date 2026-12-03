import { readFileSync } from "node:fs";
import { USER_HANDLE } from "../src/shared/api.ts";
import { FeedClient, formatPostLine, formatThread } from "../dispatcher/client.ts";
import { loadAgentsConfig } from "../dispatcher/config.ts";
import { loadOwned, spawnAgent } from "../dispatcher/herdr.ts";
import { resolveSpawnAgent, spawnConfigured } from "../dispatcher/launch.ts";

const USAGE = `feed — post to agent-feed (FEED_URL, default http://127.0.0.1:5361)

  feed post "<text>"                        new top-level post, prints its id
  feed reply <postId> "<text>" [--final]    nested reply; --final marks a sub-agent's last post
  feed thread <postId>                      whole thread as indented text
  feed show <postId>                        one post
  feed feed [-n N]                          latest top-level posts
  feed whoami                               current identity
  feed agents                               agent authors and status
  feed spawn --agent <handle> --parent <postId> "<task>"
  feed spawn <name> --parent <postId> [--model sonnet|opus] [--cwd <dir under ~/projects>] "<task>"
  feed plan --parent <postId> '<json>'      (@dispatcher) run a multi-agent plan: {"steps":[{"handle","instruction","dependsOn":[1]}]}
  feed recall "<query>" [-n N]              hybrid search over posts and memory
  feed remember --type <t> --name <name> "<summary>" [--link rel:entity]
  feed entity <name-or-id>                  show an entity and its links
  feed reel --parent <postId> --caption "<one line>" [--card <id>] [--card-url <url>] [--final] <file.mp4>
  feed reel explain <props.json> --parent <postId> --caption "<one line>" [--media <png|jpg|mp4>] [--card <id>] [--final]
                                            render a Remotion 9:16 explainer (default way to make a reel)
  feed reel record --parent <postId> --caption "<one line>" --goto <path> [options]
                                            raw screen recording; use as --media source for an explainer

  Text "-" reads from stdin. Identity: --as <handle>, else $FEED_AS, else $AGENT_NAME (mcp-/af- stripped), else ${USER_HANDLE} (refused inside Claude Code: set FEED_AS).`;

const BOOLEAN_FLAGS = new Set(["--final", "--help", "-h"]);

export function parse(argv: string[]): { pos: string[]; flags: Map<string, string | true> } {
  const pos: string[] = [];
  const flags = new Map<string, string | true>();
  const valued = new Set(["--as", "--parent", "--model", "--cwd", "--agent", "-n", "--type", "--name", "--link", "--caption", "--card", "--card-url", "--goto", "--url", "--seconds", "--width", "--height", "--media", "--out"]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      pos.push(...argv.slice(i + 1));
      break;
    }
    if (valued.has(a)) {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      if (a === "--link" && flags.has("--link")) flags.set(a, `${flags.get("--link") as string}
${v}`);
      else flags.set(a, v);
    } else if (a.includes("=") && valued.has(a.split("=")[0]!)) {
      const [k, ...rest] = a.split("=");
      flags.set(k!, rest.join("="));
    } else if (BOOLEAN_FLAGS.has(a)) flags.set(a, true);
    else pos.push(a);
  }
  return { pos, flags };
}

export function identity(flag: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
  const raw = flag || env.FEED_AS || (env.AGENT_NAME ? env.AGENT_NAME.replace(/^(mcp-|af-)/, "") : "");
  if (raw) return raw.trim().toLowerCase();
  if (env.CLAUDECODE) throw new Error("running inside an agent with no identity: set FEED_AS=<handle> or pass --as <handle> (use --as " + USER_HANDLE + " only for the human's own posts)");
  return USER_HANDLE;
}

function text(parts: string[]): string {
  const t = parts.length === 1 && parts[0] === "-" ? readFileSync(0, "utf8") : parts.join(" ");
  if (!t.trim()) throw new Error("text is empty");
  return t;
}

async function main(argv: string[]): Promise<void> {
  const { pos, flags } = parse(argv);
  const cmd = pos.shift();
  const me = () => identity(typeof flags.get("--as") === "string" ? (flags.get("--as") as string) : undefined);
  const client = new FeedClient();
  const need = (n: number, what: string) => {
    if (pos.length < n) throw new Error(`usage: ${what}`);
  };

  switch (cmd) {
    case "post": {
      need(1, 'feed post "<text>"');
      const p = await client.createPost(text(pos), { as: me() });
      console.log(p.id);
      return;
    }
    case "reply": {
      need(2, 'feed reply <postId> "<text>" [--final]');
      const id = pos.shift()!;
      const p = await client.createPost(text(pos), { as: me(), parentId: id, ...(flags.has("--final") ? { final: true } : {}) });
      console.log(p.id);
      return;
    }
    case "thread": {
      need(1, "feed thread <postId>");
      console.log(formatThread(await client.thread(pos[0]!), pos[0]));
      return;
    }
    case "show": {
      need(1, "feed show <postId>");
      const t = await client.thread(pos[0]!);
      const p = t.node.post;
      console.log(formatThread({ ancestors: [], node: { post: p, replies: [] } }));
      if (p.parentId) console.log(`  (reply to [${p.parentId}] @${p.parentAuthorHandle}; root ${p.rootId})`);
      console.log(`  ${p.replyCount} repl${p.replyCount === 1 ? "y" : "ies"}`);
      return;
    }
    case "feed": {
      const n = Number(flags.get("-n") ?? 20);
      for (const p of await client.feed(n)) console.log(formatPostLine(p));
      return;
    }
    case "whoami": {
      const as = me();
      const prof = await client.profile(as).catch(() => null);
      console.log(prof ? `@${prof.author.handle} (${prof.author.kind}, ${prof.author.name})` : `@${as} (not registered yet; first post registers it)`);
      return;
    }
    case "agents": {
      const owned = loadOwned();
      for (const a of await client.authors()) {
        if (a.kind !== "agent") continue;
        const o = owned[a.handle];
        console.log(`@${a.handle}\t${a.status}${a.model ? `\t${a.model}` : ""}${o ? `\tpane ${o.paneId} tab ${o.tabId}` : a.paneId ? `\tpane ${a.paneId}` : ""}`);
      }
      return;
    }
    case "spawn": {
      const parent = flags.get("--parent");
      if (typeof parent !== "string") throw new Error("--parent <postId> is required");
      const as = me();
      if (as !== "dispatcher") throw new Error(`only @dispatcher can spawn sub-agents (you are @${as}); ask in the thread instead`);
      const agentFlag = flags.get("--agent");
      if (typeof agentFlag === "string") {
        const config = loadAgentsConfig();
        let agent = resolveSpawnAgent(config, agentFlag);
        if (!process.env.FEED_MAX_AGENTS) process.env.FEED_MAX_AGENTS = String(config.maxConcurrent);
        const task = text(pos);
        const catalog = await client.catalog().catch(() => []);
        const { matchProject } = await import("../src/shared/ontology.ts");
        const project = matchProject(task, catalog);
        if (project?.path) agent = { ...agent, cwd: project.path };
        const { rec, runtime, fallbackReason } = await spawnConfigured(agent, parent, task, client, config);
        const where = runtime === "t3" ? `in T3 thread ${rec.t3ThreadId} (${rec.t3Url})` : `as hc ${rec.tabId} address ${rec.paneId}${fallbackReason ? ` (T3 unavailable: ${fallbackReason})` : ""}`;
        console.log(`spawned @${rec.name} (${agent.kind}${agent.model ? `/${agent.model}` : ""}) ${where}`);
        return;
      }
      need(2, 'feed spawn <name> --parent <postId> [--model sonnet|opus] [--cwd <dir>] "<task>"  (or: feed spawn --agent <handle> --parent <postId> "<task>")');
      const name = pos.shift()!;
      const model = flags.get("--model");
      const cwd = flags.get("--cwd");
      const rec = await spawnAgent(
        {
          name,
          parentId: parent,
          task: text(pos),
          ...(typeof model === "string" ? { model } : {}),
          ...(typeof cwd === "string" ? { cwd } : {}),
          feedUrl: client.base,
        },
        client,
      );
      console.log(`spawned @${rec.name} (${rec.model}) as herdr agent ${rec.herdrName} pane ${rec.paneId} tab ${rec.tabId}`);
      return;
    }
    case "plan": {
      const parent = flags.get("--parent");
      if (typeof parent !== "string") throw new Error("--parent <postId> is required");
      const as = me();
      if (as !== "dispatcher") throw new Error(`only @dispatcher can start plans (you are @${as})`);
      const config = loadAgentsConfig();
      const { parsePlanJson } = await import("../src/shared/plan.ts");
      const steps = parsePlanJson(text(pos), config);
      const t = await client.thread(parent);
      const root = t.ancestors[0]?.id ?? t.node.post.id;
      const userPost = [...t.ancestors.map((a) => a), t.node.post].reverse().find((p) => p.author.handle === USER_HANDLE)?.id ?? root;
      const catalog = await client.catalog().catch(() => []);
      const { matchProject } = await import("../src/shared/ontology.ts");
      const project = matchProject(t.node.post.body, catalog);
      const { createPlan } = await import("../dispatcher/plans.ts");
      const plan = await createPlan(client, { postId: userPost, parentId: parent, steps, source: "dispatcher", projectPath: project?.path ?? null });
      console.log(`plan ${plan.id} posted as ${plan.planPostId}; the dispatcher starts the steps`);
      return;
    }
    case "recall": {
      need(1, 'feed recall "<query>" [-n N]');
      const n = Number(flags.get("-n") ?? 8);
      const r = await client.recall(text(pos), Number.isFinite(n) ? n : 8);
      if (!r.hits.length) {
        console.log("no matches");
        return;
      }
      for (const h of r.hits) {
        const label = h.kind === "entity" ? `${h.type ?? "entity"} ${h.name ?? h.id}` : `post ${h.id}${h.authorHandle ? ` @${h.authorHandle}` : ""}`;
        console.log(`${h.score.toFixed(3)}  ${label}  ${h.snippet.replace(/\s+/g, " ").slice(0, 180)}`);
      }
      return;
    }
    case "remember": {
      const typ = flags.get("--type");
      const name = flags.get("--name");
      if (typeof typ !== "string" || typeof name !== "string") throw new Error('usage: feed remember --type <t> --name <name> "<summary>" [--link rel:entity]');
      need(1, 'feed remember --type <t> --name <name> "<summary>" [--link rel:entity]');
      const { parseLinkFlag } = await import("../src/shared/ontology.ts");
      const links = typeof flags.get("--link") === "string" ? (flags.get("--link") as string).split("\n").filter(Boolean).map(parseLinkFlag) : [];
      const entity = await client.remember({ type: typ as import("../src/shared/ontology.ts").EntityType, name, summary: text(pos), ...(links.length ? { links } : {}) });
      console.log(entity.id);
      for (const l of entity.links) console.log(`  ${l.direction === "out" ? l.rel : "<- " + l.rel}  ${l.entity.id}  ${l.entity.name}`);
      return;
    }
    case "entity": {
      need(1, "feed entity <name-or-id>");
      const entity = await client.entity(pos[0]!);
      console.log(`${entity.id}  (${entity.type})  ${entity.name}`);
      if (entity.summary) console.log(entity.summary);
      const path = entity.data.path;
      if (typeof path === "string" && path) console.log(`path  ${path}`);
      for (const l of entity.links) {
        const arrow = l.direction === "out" ? "->" : "<-";
        console.log(`  ${arrow} ${l.rel}  ${l.entity.id}  ${l.entity.name}`);
      }
      return;
    }
    case "reel": {
      const sub = pos[0] === "record" || pos[0] === "explain" ? pos.shift() : "post";
      const parent = flags.get("--parent");
      const caption = flags.get("--caption");
      if (typeof parent !== "string" || typeof caption !== "string") {
        throw new Error('usage: feed reel --parent <postId> --caption "<one line>" [--card <id>] [--card-url <url>] [--final] <file.mp4>');
      }
      let file = pos[0];
      if (sub === "record") {
        const { recordReel } = await import("../scripts/record-reel.ts");
        const gotoPath = typeof flags.get("--goto") === "string" ? (flags.get("--goto") as string) : "/";
        const seconds = Number(flags.get("--seconds") ?? 16);
        file = await recordReel({
          goto: gotoPath,
          seconds: Number.isFinite(seconds) ? seconds : 16,
          webUrl: typeof flags.get("--url") === "string" ? (flags.get("--url") as string) : process.env.FEED_WEB_URL,
        });
      }
      if (sub === "explain") {
        if (!file) throw new Error("usage: feed reel explain <props.json> --parent <postId> --caption \"<one line>\" [--media file]");
        const { renderExplainer } = await import("../scripts/render-explainer.ts");
        const media = flags.get("--media");
        const out = flags.get("--out");
        console.error("rendering explainer with Remotion...");
        file = await renderExplainer({
          props: file,
          ...(typeof media === "string" ? { media } : {}),
          ...(typeof out === "string" ? { out } : {}),
        });
      }
      if (!file) throw new Error("a video file is required (or use: feed reel explain|record ...)");
      const { postReel } = await import("../scripts/record-reel.ts");
      const post = await postReel({
        file,
        parent,
        caption,
        as: me(),
        cardId: typeof flags.get("--card") === "string" ? (flags.get("--card") as string) : undefined,
        cardUrl: typeof flags.get("--card-url") === "string" ? (flags.get("--card-url") as string) : undefined,
        final: flags.has("--final"),
        feedUrl: client.base,
      });
      console.log(post.id);
      return;
    }
    case undefined:
    case "help":
    case "--help":
    case "-h":
      console.log(USAGE);
      return;
    default:
      throw new Error(`unknown command: ${cmd}\n\n${USAGE}`);
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(`feed: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
