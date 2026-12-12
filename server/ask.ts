import { todoQuestion } from "../src/shared/blocks.ts";
import { findLists, type BlockStore } from "./blocks.ts";
import type { Answer } from "../src/shared/activity.ts";
import { matchProject, tokenize } from "../src/shared/ontology.ts";
import { HttpError, type FeedDb } from "./db.ts";
import type { Memory } from "./memory.ts";

// Search stored work without submitting a post or giving a model a tool session.
export async function ask(db: FeedDb, memory: Memory, params: URLSearchParams, blocks?: BlockStore): Promise<Answer> {
  const question = params.get("q")?.trim();
  if (!question || question.length > 1000) throw new HttpError(400, "Ask a question of up to 1000 characters.");
  const catalog = memory.catalog();
  const context = db.postById(params.get("context") ?? "");
  const root = context && db.postById(context.rootId);
  const selected = params.get("project");
  const project = selected ? catalog.find(p => p.id === selected) :
    matchProject(question, catalog) ?? matchProject(root?.body ?? "", catalog);
  if (selected && !project) throw new HttpError(400, "Choose an available project.");
  if (blocks && todoQuestion(question)) {
    const lists = findLists(blocks.todos.list().filter(list => {
      if (!project) return true;
      const source = db.postById(list.postId);
      return source && matchProject(db.postById(source.rootId)?.body ?? "", catalog)?.id === project.id;
    }), question);
    return { scope: project ? "Lists · " + project.name : "Saved lists", todoIds: lists.map(l => l.id),
      matches: lists.map(list => ({
        id: list.postId, rootId: db.postById(list.postId)?.rootId ?? list.postId, handle: list.owner,
        title: list.title, excerpt: list.items.filter(i => i.status !== "done").map(i => i.text).join(", ").slice(0,500),
        date: list.updatedAt, final: false,
      })) };
  }
  const vague = new Set(["asked", "update", "updates", "project", "thing", "previously", "find", "me", "it", "an", "we", "my", "work", "done", "show", "is", "do", "get", "ago", "made"]);
  const words = tokenize(question).filter(t => !vague.has(t));
  const query = [project?.name, ...words, !project && root?.body.slice(0, 160)].filter(Boolean).join(" ");
  const hits = !query ? [] : process.env.FEED_SKIP_EMBED === "1" ? memory.recall(query, 30) :
    await memory.recallAsync(query, 30, memory.engine.embeddings());
  const scores = new Map<string, number>();
  const candidates = new Map<string, string>();
  if (root && !selected && !words.length) candidates.set(root.id, root.id);
  for (const hit of hits) {
    if (hit.kind !== "post") continue;
    const post = db.postById(hit.id);
    if (post && post.id !== context?.id && !candidates.has(post.rootId)) {
      candidates.set(post.rootId, post.id);
      scores.set(post.rootId, hit.score);
    }
  }
  // A vague question can still recover recent requests, including unembedded ones.
  const recent = db.db.prepare(`SELECT p.root_id FROM posts p JOIN authors a ON a.id=p.author_id
    WHERE a.kind='user' GROUP BY p.root_id ORDER BY MAX(p.id) DESC LIMIT 100`).all();
  if (!words.length || project) for (const row of recent) {
    const id = String(row.root_id);
    if (!candidates.has(id)) candidates.set(id, id);
  }
  const ranked: { match: Answer["matches"][number], overlap: number }[] = [];
  for (const [id, hit] of candidates) {
    const post = db.postById(id);
    if (!post) continue;
    const thread = [post, ...db.activityPosts([id])];
    if (project && !thread.some(p => matchProject(p.body, catalog)?.id === project.id)) continue;
    const source = thread.find(p => p.id === hit)!;
    const answer = source.author.kind === "agent" && words.length ? source :
      thread.findLast(p => p.final) ?? thread.findLast(p => p.author.kind === "agent") ?? source;
    const tokens = new Set(thread.flatMap(p => tokenize(p.body)));
    const overlap = (scores.get(id) ?? 0) + memory.engine.preferences.retrieval.keyword *
      words.filter(word => tokens.has(word)).length / Math.max(1, words.length);
    ranked.push({ overlap, match: { rootId: id, title: post.body.slice(0, 150), id: answer.id, handle: answer.author.handle,
      excerpt: answer.body.slice(0, 500), date: answer.createdAt, final: answer.final } });
  }
  // Combine ranked retrieval with coverage across the whole conversation.
  ranked.sort((a, b) => words.length ? b.overlap - a.overlap : b.match.date.localeCompare(a.match.date));
  const matches = ranked.slice(0, 5).map(r => r.match);
  return { scope: project?.name ?? (root ? "Related to this thread" : words.length ? "All projects" : "Recent requests · choose a project to narrow these down"), matches };
}
