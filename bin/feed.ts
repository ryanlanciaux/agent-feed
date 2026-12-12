import { poolStatus } from "../dispatcher/pool.ts";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { CreateExplainerRequest, ExplainerKind } from "../src/shared/explainer.ts";
import type { RoutineScheduleKind } from "../src/shared/schedule.ts";
import { USER_HANDLE } from "../src/shared/api.ts";
import { FeedClient, formatPostLine, formatThread } from "../dispatcher/client.ts";
import { agentByHandle, effectiveOrchestration, type AgentsConfig } from "../src/shared/agents.ts";
import { loadAgentsConfig } from "../dispatcher/config.ts";
import { loadOwned, spawnAgent } from "../dispatcher/herdr.ts";
import { resolveSpawnAgent, spawnConfigured } from "../dispatcher/launch.ts";

const USAGE = `feed — post to agent-feed (FEED_URL, default http://127.0.0.1:5361)

  feed post "<text>"                        new top-level post, prints its id
  feed reply <postId> "<text>" [--final|--ask|--failed]    nested reply; --final marks a sub-agent's last post
  feed thread <postId>                      whole thread as indented text
  feed show <postId>                        one post
  feed feed [-n N]                          latest top-level posts
  feed whoami                               current identity
  feed agents                               agent authors and status
  feed handoff <postId> <handle> "<next task and context>"
  feed spawn --agent <handle> --parent <postId> "<task>"
  feed spawn <name> --parent <postId> [--model sonnet|opus] [--cwd <dir under ~/projects>] "<task>"
  feed plan --parent <postId> '<json>'      (@dispatcher) run a multi-agent plan: {"steps":[{"handle","instruction","dependsOn":[1]}]}
  feed pool                                 list pool entries and free slots
  feed work start --parent <postId> [--lane <pool-id>] [--title <assignment>] [--cwd <dir>] [--read-only] "<task>"  (@dispatcher)
  feed work steer <id> "<note>"              queue a follow-up in the same workspace
  feed work start --lane <lane> [--parent <postId>] [--cwd <dir>] [--no-worktree] "<task>"
                                            (orchestrator agents) start a silent worker in a lane from agents.json; prints its id
  feed work wait [id...] [--timeout <sec>]  block until workers finish (default 90s; exit 2 if some are still running)
  feed work collect <id...>                 print a worker's report, branch, commits and diffstat
  feed work ls                              your workers
  feed work stop <id...|--all>              stop running workers
  feed work clean [id...] [--all] [--force] remove finished workers and their worktrees (unmerged branches are kept)
  feed ask "<question>" [--parent <postId>]   find previous work with source links
  feed recall "<query>" [-n N]              hybrid search over posts and memory
  feed remember --type <t> --name <name> "<summary>" [--link rel:entity]
  feed entity <name-or-id>                  show an entity and its links
  feed notes [@handle] [--set "<text>" | --append "<line>"]
                                            read or update an agent's persistent working memory
  feed session [list|reset <id|@handle>]    inspect or reset persistent agent sessions
  feed routines                             list scheduled routines
  feed routine add --name "<n>" --agent <h> --kind interval|cron|git_push|manual --expr "<e>" [--cwd <dir>] "<prompt>"
  feed routine run <id>                     trigger a routine now
  feed explain --title "<title>" [--parent <postId>] [--kind architecture|walkthrough|diff|investigation|plan] [--file <json>] [--auto-diff] [--cwd <dir>] [--final] "<summary>"
                                            post a structured explainer card for large work
  feed reply <postId> "Which one?" --ask --choice "First" --choice "Second"
  feed todo list | show <id> | create <parentPostId> <title> [task ...]
  feed todo status <listId> <itemId> open|doing|done | add <listId> <text>
  Add --todo <listId> to embed a live list or --blocks <file.json> for ordered reply blocks.
  Add --media <path> to post or reply for each inline image or video (up to 12).
  feed reel --parent <postId> --caption "<one line>" [--card <id>] [--card-url <url>] [--final] <file.mp4>
  feed reel explain <props.json> --parent <postId> --caption "<one line>" [--media <png|jpg|mp4>] [--card <id>] [--final]
                                            render a Remotion 9:16 explainer (default way to make a reel)
  feed reel record --parent <postId> --caption "<one line>" --goto <path> [options]
                                            raw screen recording; use as --media source for an explainer

  Text "-" reads from stdin. Identity: --as <handle>, else $FEED_AS, else $AGENT_NAME (mcp-/af- stripped), else ${USER_HANDLE} (refused inside Claude Code: set FEED_AS).`;

const BOOLEAN_FLAGS = new Set(["--read-only", "--ask", "--failed", "--final", "--help", "-h", "--auto-diff", "--all", "--force", "--no-worktree"]);

export function parse(argv: string[]): { pos: string[]; flags: Map<string, string | true> } {
  const pos: string[] = [];
  const flags = new Map<string, string | true>();
  const setFlag = (key: string, value: string) => {
    if ((key === "--media" || key === "--choice") && /[\r\n]/.test(value)) throw new Error("Expected one value per flag");
    flags.set(key, (key === "--choice" || key === "--link" || key === "--media") && flags.has(key) ? flags.get(key) + "\n" + value : value);
  };
  const valued = new Set([
    "--as", "--parent", "--model", "--cwd", "--agent", "-n", "--type", "--name", "--link",
    "--caption", "--card", "--card-url", "--goto", "--url", "--seconds", "--width", "--height",
    "--choice", "--todo", "--blocks", "--media", "--out", "--title", "--kind", "--file", "--set", "--append", "--expr", "--body", "--diagram", "--lane", "--timeout",
  ]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      pos.push(...argv.slice(i + 1));
      break;
    }
    if (valued.has(a)) {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      setFlag(a, v);
    } else if (a.includes("=") && valued.has(a.split("=")[0]!)) {
      const [k, ...rest] = a.split("=");
      setFlag(k!, rest.join("="));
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

/** Commands that write to the feed or to shared state. A silent worker (FEED_WORKER set by `feed work start`) may only read. */
const WORKER_WRITE_COMMANDS = new Set(["post", "reply", "handoff", "spawn", "plan", "explain", "reel", "routine", "remember", "work"]);

/** Error message when a worker runs a command it may not, else null. Also keeps delegation at depth 1: workers cannot `work` or `spawn`. */
export function workerRefusal(cmd: string | undefined, flags: ReadonlyMap<string, string | true>, sub: string | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!env.FEED_WORKER || !cmd) return null;
  const writesNotes = (cmd === "notes" && (flags.has("--set") || flags.has("--append"))) || (cmd.startsWith("session") && sub === "reset");
  const writesList = cmd === "todo" && sub !== "list" && sub !== "show";
  if (!writesList && !WORKER_WRITE_COMMANDS.has(cmd) && !writesNotes) return null;
  return `refused: you are a silent worker for @${env.FEED_WORKER_OWNER ?? "your owner"} (FEED_WORKER=1), so "feed ${cmd}" is not allowed. Put everything in your final message; the owner posts the rollup.`;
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
  const refusal = workerRefusal(cmd, flags, pos[0]);
  if (refusal) throw new Error(refusal);
  const client = new FeedClient();
  const replyBlocks = () => {
    if (flags.has("--blocks") && flags.has("--todo")) throw new Error("Include the todo in the blocks file instead.");
    if (flags.has("--blocks")) return JSON.parse(readFileSync(String(flags.get("--blocks")), "utf8"));
    if (flags.has("--todo")) return [{ type: "todo", id: String(flags.get("--todo")) }];
  };
  const files = (flags.get("--media") as string | undefined)?.split("\n");
  const need = (n: number, what: string) => {
    if (pos.length < n) throw new Error(`usage: ${what}`);
  };

  switch (cmd) {
    case "todo": {
      const [action, id, value, status] = pos;
      const print = (data: unknown) => console.log(JSON.stringify(data, null, 2));
      if (action === "list") return print(await client.todos());
      if (!id) throw new Error("Specify a list ID or parent post for todo create");
      if (action === "show") return print(await client.todo(id));
      if (action === "create" && value) {
        const post = await client.createPost(value, { as: me(), parentId: id }, [], [
          { type: "todo", title: value, items: pos.slice(3) },
        ]);
        const ref = post.blocks?.find(b => b.type === "todo");
        if (ref?.type !== "todo") throw new Error("List was not saved");
        return print(await client.todo(ref.id));
      }
      if (action === "status" && value && (status === "open" || status === "doing" || status === "done")) {
        const { revision } = await client.todo(id);
        return print(await client.patchTodo(id, { revision, action: "edit", itemId: value, status }, me()));
      }
      if (action === "add" && value) {
        const { revision } = await client.todo(id);
        return print(await client.patchTodo(id, { revision, action, text: text(pos.slice(2)) }, me()));
      }
      throw new Error("See feed --help for todo commands.");
    }
    case "post": {
      need(1, 'feed post "<text>"');
      const p = await client.createPost(text(pos), { as: me() }, files, replyBlocks());
      console.log(p.id);
      return;
    }
    case "handoff": {
      need(3, 'feed handoff <postId> <handle> "<next task and context>"');
      const parentId = pos.shift()!;
      const target = resolveSpawnAgent(loadAgentsConfig(), pos.shift()!.replace(/^@/, ""));
      const as = me();
      if (as === target.handle || as === USER_HANDLE) throw new Error("Choose a different agent for the handoff.");
      const p = await client.createPost(`Hand off to @${target.handle}?\n${text(pos)}`, { as, parentId, attention: "ask" });
      console.log(p.id);
      return;
    }
    case "reply": {
      need(2, 'feed reply <postId> "<text>" [--final|--ask|--failed]');
      const id = pos.shift()!;
      if (["--ask", "--failed", "--final"].filter(flag => flags.has(flag)).length > 1) throw new Error("choose one of --ask, --failed or --final");
      const p = await client.createPost(text(pos), { as: me(), parentId: id,
        ...(flags.has("--choice") ? { choices: String(flags.get("--choice")).split("\n") } : {}),
        ...(flags.has("--ask") ? { attention: "ask" } : flags.has("--failed") ? { attention: "failed" } : {}), ...(flags.has("--final") ? { final: true } : {}) }, files, replyBlocks());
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
      if (process.env.FEED_POOL_PARENT) throw new Error("Use feed work start for primary delegation");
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
        const context = await client.thread(parent);
        const project = matchProject(context.ancestors[0]?.body ?? context.node.post.body, catalog) ?? matchProject(task, catalog);
        if (project?.path) agent = { ...agent, cwd: project.path };
        const { rec, runtime, fallbackReason } = await spawnConfigured(agent, parent, task, client, config);
        const where =
          runtime === "t3"
            ? `in T3 thread ${rec.t3ThreadId} (${rec.t3Url})`
            : runtime === "session"
              ? `in persistent session ${rec.sessionId}`
              : `as hc ${rec.tabId} address ${rec.paneId}${fallbackReason ? ` (T3 unavailable: ${fallbackReason})` : ""}`;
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
      if (process.env.FEED_POOL_PARENT && process.env.FEED_NAMED_PLAN !== "1") throw new Error("Use feed work for ordinary requests");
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
      const project = matchProject(t.ancestors[0]?.body ?? t.node.post.body, catalog);
      const { createPlan } = await import("../dispatcher/plans.ts");
      const plan = await createPlan(client, { postId: userPost, parentId: parent, steps, source: "dispatcher", projectPath: project?.path ?? null });
      console.log(`plan ${plan.id} posted as ${plan.planPostId}; the dispatcher starts the steps`);
      return;
    }
    case "pool": {
      const { listJobs } = await import("../dispatcher/workers.ts");
      const { primary, entries, pool, slots } = poolStatus(loadAgentsConfig(), listJobs());
      console.log(`Primary ${primary.kind}/${primary.model || "default"} · ${pool.mode} · ${slots} free · max ${pool.maxWorkers} · review ${pool.review}`);
      for (const e of entries) console.log(`${e.id}  ${e.kind}/${e.model || "default"}  ${e.busy} busy  ${e.available} available${e.enabled ? "" : " (disabled)"}`);
      return;
    }
    case "work":
      return workCommand(pos, flags, me(), client);
    case "ask": {
      need(1, 'feed ask "<question>" [--parent <postId>]');
      const { defaultPostUrl } = await import("../server/media.ts");
      const context = flags.get("--parent");
      const answer = await client.ask(text(pos), typeof context === "string" ? context : "");
      console.log(answer.scope);
      if (!answer.matches.length) console.log("No matching threads.");
      for (const m of answer.matches) {
        console.log(`${m.date.slice(0, 10)} · ${m.title} · ${defaultPostUrl(m.rootId)}`);
        if (m.id !== m.rootId) console.log(`  @${m.handle}: ${m.excerpt} · ${defaultPostUrl(m.id)}`);
      }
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
    case "notes": {
      const target = pos[0]?.startsWith("@") ? pos.shift()!.slice(1).toLowerCase() : me();
      const setVal = flags.get("--set");
      const appendVal = flags.get("--append");
      if (typeof setVal === "string") {
        const note = await client.setNote(target, setVal === "-" ? readFileSync(0, "utf8") : setVal);
        console.log(`updated notes for @${note.handle} (${note.notes.length} chars)`);
        return;
      }
      if (typeof appendVal === "string") {
        const note = await client.appendNote(target, appendVal);
        console.log(`appended note for @${note.handle}`);
        return;
      }
      const note = await client.note(target);
      console.log(note.notes || `(no working memory notes for @${note.handle})`);
      return;
    }
    case "session":
    case "sessions": {
      const sub = pos.shift() ?? "list";
      if (sub === "reset") {
        need(1, "feed session reset <sessionId|@handle>");
        const target = pos[0]!;
        if (target.startsWith("@")) {
          const r = await client.resetHandleSessions(target.slice(1));
          console.log(`reset ${r.resetCount} session(s) for @${r.handle}`);
        } else {
          const s = await client.resetSession(target);
          console.log(`reset session ${s.id} (@${s.handle})`);
        }
        return;
      }
      const handle = pos[0]?.replace(/^@/, "");
      const list = await client.sessions(handle ? { handle } : {});
      if (!list.length) {
        console.log("(no sessions yet)");
        return;
      }
      for (const s of list) {
        console.log(`${s.id}\t@${s.handle}\t${s.scope}:${s.scopeKey}\t${s.provider}/${s.model || "default"}\t${s.turns} turns\t${s.externalSessionId ? "native" : "managed"}`);
      }
      return;
    }
    case "routines": {
      const list = await client.routines();
      if (!list.length) {
        console.log("(no routines configured)");
        return;
      }
      for (const r of list) {
        console.log(`${r.id}\t${r.enabled ? "on" : "off"}\t@${r.agentHandle}\t${r.scheduleKind}:${r.scheduleExpr}\t${r.name}${r.lastStatus ? `\tlast:${r.lastStatus}` : ""}`);
      }
      return;
    }
    case "routine": {
      const sub = pos.shift();
      if (sub === "add") {
        const name = flags.get("--name");
        const agentHandle = flags.get("--agent");
        const kind = flags.get("--kind") ?? "interval";
        const expr = flags.get("--expr") ?? "";
        if (typeof name !== "string" || typeof agentHandle !== "string") {
          throw new Error('usage: feed routine add --name "<name>" --agent <handle> --kind interval|cron|git_push|manual --expr "<expr>" "<prompt>"');
        }
        need(1, 'feed routine add ... "<prompt>"');
        const cwd = flags.get("--cwd");
        const created = await client.createRoutine({
          name,
          agentHandle,
          prompt: text(pos),
          scheduleKind: String(kind) as RoutineScheduleKind,
          scheduleExpr: String(expr),
          ...(typeof cwd === "string" ? { cwd } : {}),
        });
        console.log(created.id);
        return;
      }
      if (sub === "run") {
        need(1, "feed routine run <id>");
        await client.triggerRoutine(pos[0]!);
        console.log(`triggered routine ${pos[0]}`);
        return;
      }
      if (sub === "toggle") {
        need(1, "feed routine toggle <id>");
        const { routine } = await client.routine(pos[0]!);
        const updated = await client.patchRoutine(routine.id, { enabled: !routine.enabled });
        console.log(`${updated.id} ${updated.enabled ? "enabled" : "disabled"}`);
        return;
      }
      if (sub === "rm" || sub === "delete") {
        need(1, "feed routine rm <id>");
        await client.deleteRoutine(pos[0]!);
        console.log(`deleted routine ${pos[0]}`);
        return;
      }
      throw new Error("usage: feed routine add|run|toggle|rm ...");
    }
    case "explain": {
      const fileFlag = flags.get("--file");
      let payload: Partial<CreateExplainerRequest> = {};
      if (typeof fileFlag === "string") {
        const raw = fileFlag === "-" ? readFileSync(0, "utf8") : readFileSync(fileFlag, "utf8");
        payload = JSON.parse(raw) as Partial<CreateExplainerRequest>;
      }
      const title = (typeof flags.get("--title") === "string" ? (flags.get("--title") as string) : payload.title) ?? "";
      const summary = (pos.length ? text(pos) : payload.summary) ?? "";
      if (!title.trim() || !summary.trim()) {
        throw new Error('usage: feed explain --title "<title>" [--parent <postId>] [--kind architecture|walkthrough|diff|investigation|plan] [--file <json>] [--auto-diff] [--final] "<summary>"');
      }
      const parentFlag = flags.get("--parent");
      const kindFlag = flags.get("--kind");
      const bodyFlag = flags.get("--body");
      const diagramFlag = flags.get("--diagram");
      let stats = payload.stats;
      let sections = payload.sections ? [...payload.sections] : [];
      if (flags.has("--auto-diff")) {
        const cwd = typeof flags.get("--cwd") === "string" ? (flags.get("--cwd") as string) : process.cwd();
        const auto = collectGitDiffExplainer(cwd);
        if (auto.stats && !stats) stats = auto.stats;
        if (auto.files.length) {
          sections.push({
            heading: "Changed files",
            body: auto.statText || `${auto.files.length} file(s) changed in working tree.`,
            files: auto.files,
          });
        }
      }
      const req: CreateExplainerRequest = {
        ...(typeof parentFlag === "string" ? { parentId: parentFlag } : payload.parentId ? { parentId: payload.parentId } : {}),
        as: me(),
        ...(flags.has("--final") || payload.final ? { final: true } : {}),
        ...(typeof bodyFlag === "string" ? { body: bodyFlag } : payload.body ? { body: payload.body } : {}),
        title: title.trim(),
        summary: summary.trim(),
        kind: (typeof kindFlag === "string" ? kindFlag : (payload.kind ?? "walkthrough")) as ExplainerKind,
        ...(sections.length ? { sections } : {}),
        ...(payload.steps?.length ? { steps: payload.steps } : {}),
        ...(stats ? { stats } : {}),
        ...(typeof diagramFlag === "string" ? { diagram: diagramFlag } : payload.diagram ? { diagram: payload.diagram } : {}),
      };
      const created = await client.createExplainer(req);
      console.log(created.post.id);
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

export async function workCommand(
  pos: string[],
  flags: Map<string, string | true>,
  as: string,
  client: FeedClient,
  config: AgentsConfig = loadAgentsConfig(),
): Promise<void> {
  const w = await import("../dispatcher/workers.ts");
  const sub = pos.shift();
  const pool = as === "dispatcher" ? poolStatus(config, w.listJobs()).pool : undefined;
  const scope = pool && process.env.FEED_POOL_PARENT;
  const jobs = () => w.listJobs(as).filter(j => !scope || j.parentId === scope);
  if (scope && sub !== "start") {
    const allowed = new Set(jobs().map(j => j.id));
    if (pos.slice(0, sub === "steer" ? 1 : pos.length).some(id => !allowed.has(id)))
      throw new Error("Unknown worker for this post");
    if (flags.has("--force")) throw new Error("Forced cleanup is unavailable to the primary");
  }
  const owner = pool ? { orchestration: { lanes: {}, maxWorkers: pool.maxWorkers } } : agentByHandle(config, as);
  if (!owner?.orchestration) throw new Error(`@${as} is not an orchestrator: add an orchestration block to its agents.json entry`);
  const orch = effectiveOrchestration(owner.orchestration);
  const ids = (): string[] => {
    if (!pos.length) throw new Error(`usage: feed work ${sub} <id...>`);
    return [...pos];
  };
  switch (sub) {
    case "start": {
      const lane = flags.get("--lane") ?? (pool ? "" : undefined);
      if (typeof lane !== "string") throw new Error(`usage: feed work start --lane <${Object.keys(owner.orchestration.lanes).join("|")}> [--parent <postId>] [--cwd <dir>] [--no-worktree] "<task>"`);
      const cwdFlag = flags.get("--cwd");
      const parent = flags.get("--parent");
      const { job, warnings, pruned } = w.startWorker({
        config,
        owner: as,
        lane,
        readOnly: flags.has("--read-only"),
        assignment: String(flags.get("--title") ?? ""),
        task: text(pos),
        parentId: typeof parent === "string" ? parent : null,
        cwd: typeof cwdFlag === "string" ? cwdFlag : process.cwd(),
        isolate: !flags.has("--no-worktree"),
        feedUrl: client.base,
      });
      for (const msg of warnings) console.error(`warning: ${msg}`);
      if (pruned) console.error(`pruned ${pruned} expired worker(s)`);
      console.log(`${job.id}\tstarted\tlane ${job.lane} (${job.kind}/${job.model || "default"})\t${job.branch ? `branch ${job.branch} in ${job.tree}` : `in place at ${job.workdir}`}`);
      return;
    }
    case "steer": {
      const id = pos.shift();
      if (!id) throw new Error("usage: feed work steer <id> <note>");
      w.steerJob(as, id, text(pos));
      console.log("Queued for the next turn");
      return;
    }
    case "wait": {
      if (scope && !pos.length) {
        pos.push(...jobs().filter(j => j.status === "running").map(j => j.id));
        if (!pos.length) return console.log("(no running workers)");
      }
      const secs = Number(flags.get("--timeout") ?? 90);
      if (!Number.isFinite(secs) || secs < 0) throw new Error("--timeout needs a number of seconds");
      const { finished, pending } = await w.waitForJobs(as, pos, { timeoutMs: secs * 1000 });
      for (const j of [...finished, ...pending]) console.log(w.describeJob(j));
      if (!finished.length && !pending.length) console.log("(no running workers)");
      if (pending.length) {
        console.log(`${pending.length} still running; run feed work wait again`);
        process.exitCode = 2;
      }
      return;
    }
    case "collect": {
      for (const id of ids()) {
        const job = w.loadJob(id);
        if (!job || job.owner !== as) throw new Error(`no worker ${id} for @${as}`);
        if (!w.isTerminal(job.status)) {
          console.log(`== ${id} (${job.lane}) still ${job.status}; run feed work wait ${id}`);
          continue;
        }
        console.log(`== ${id} (${job.lane}, ${job.kind}/${job.model || "default"}) ${job.status}${job.error ? `: ${job.error}` : ""}`);
        console.log(w.resultText(id).trim() || "(no report)");
        const ch = w.jobChanges(job);
        if (ch) {
          console.log(`branch ${job.branch} (base ${job.base?.slice(0, 8)}), ${ch.commits.length} commit(s)${ch.dirty ? ", UNCOMMITTED changes in the worktree" : ""}`);
          for (const c of ch.commits) console.log(`  ${c}`);
          if (ch.diffstat) console.log(ch.diffstat);
          console.log(`merge with: git merge ${job.branch}   (worktree: ${job.tree})`);
        }
        w.markCollected(id);
      }
      return;
    }
    case "ls": {
      const jobs = w.listJobs(as).filter(j => !scope || j.parentId === scope);
      if (!jobs.length) console.log("(no workers)");
      for (const j of jobs) console.log(w.describeJob(j));
      console.log(`${jobs.filter((j) => j.status === "running").length}/${orch.maxWorkers} running`);
      return;
    }
    case "stop": {
      const targets = flags.has("--all") ? jobs().filter((j) => j.status === "running").map((j) => j.id) : ids();
      for (const id of targets) console.log(w.describeJob(w.stopJob(as, id)));
      if (!targets.length) console.log("(no running workers)");
      return;
    }
    case "clean": {
      if (scope && !pos.length) {
        pos.push(...jobs().filter(j => flags.has("--all") || j.collected).map(j => j.id));
        if (!pos.length) return console.log("nothing to clean");
      }
      const r = w.cleanJobs(as, { ...(pos.length ? { ids: pos } : {}), all: flags.has("--all"), force: flags.has("--force") });
      if (r.removed.length) console.log(`removed ${r.removed.join(", ")}`);
      for (const b of r.keptBranches) console.log(`kept unmerged branch ${b} (git branch -D ${b} to drop it, or merge it)`);
      for (const s of r.skipped) console.log(`skipped ${s.id}: ${s.reason}`);
      if (!r.removed.length && !r.skipped.length) console.log("nothing to clean (collect workers first, or use --all)");
      return;
    }
    default:
      throw new Error("usage: feed work start|wait|collect|ls|steer|stop|clean ...");
  }
}

function collectGitDiffExplainer(cwd: string): {
  files: string[];
  statText: string;
  stats?: { filesChanged?: number; additions?: number; deletions?: number };
} {
  try {
    const git = (args: string[]) =>
      execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const statText = git(["diff", "--stat", "HEAD"]) || git(["diff", "--stat"]);
    const numstat = git(["diff", "--numstat", "HEAD"]) || git(["diff", "--numstat"]);
    const files: string[] = [];
    let additions = 0;
    let deletions = 0;
    for (const line of numstat.split("\n").filter(Boolean)) {
      const [a, d, f] = line.split("\t");
      if (f) files.push(f);
      if (a && /^\d+$/.test(a)) additions += Number(a);
      if (d && /^\d+$/.test(d)) deletions += Number(d);
    }
    const untracked = git(["ls-files", "--others", "--exclude-standard"]).split("\n").filter(Boolean);
    for (const u of untracked) if (!files.includes(u)) files.push(u);
    return {
      files: files.slice(0, 40),
      statText: statText.slice(0, 2000),
      ...(files.length ? { stats: { filesChanged: files.length, additions, deletions } } : {}),
    };
  } catch {
    return { files: [], statText: "" };
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(`feed: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
