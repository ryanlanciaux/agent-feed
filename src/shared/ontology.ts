import { Schema } from "effect";

export const EntityType = Schema.Literals(["project", "agent", "person", "decision", "fact", "topic"]);
export type EntityType = typeof EntityType.Type;

export const Rel = Schema.Literals(["about", "part_of", "decided_in", "works_on", "mentions"]);
export type Rel = typeof Rel.Type;

export const ENTITY_TYPES: ReadonlyArray<EntityType> = ["project", "agent", "person", "decision", "fact", "topic"];
export const RELS: ReadonlyArray<Rel> = ["about", "part_of", "decided_in", "works_on", "mentions"];

export const EntityId = Schema.String.check(Schema.isMinLength(1)).check(Schema.isMaxLength(96)).check(
  Schema.isPattern(/^[a-z][a-z0-9_.-]*:[A-Za-z0-9_.:-]+$/, { regexSource: "^[a-z][a-z0-9_.-]*:[A-Za-z0-9_.:-]+$" }),
);
export type EntityId = typeof EntityId.Type;

const JsonObject = Schema.Record(Schema.String, Schema.Unknown);

export const Entity = Schema.Struct({
  id: Schema.String,
  type: EntityType,
  name: Schema.String,
  summary: Schema.String,
  data: JsonObject,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type Entity = typeof Entity.Type;

export const Link = Schema.Struct({
  src: Schema.String,
  rel: Rel,
  dst: Schema.String,
});
export type Link = typeof Link.Type;

export const LinkedRef = Schema.Struct({
  rel: Rel,
  direction: Schema.Literals(["out", "in"]),
  entity: Entity,
});
export type LinkedRef = typeof LinkedRef.Type;

export const EntityView = Schema.Struct({
  ...Entity.fields,
  links: Schema.Array(LinkedRef),
});
export type EntityView = typeof EntityView.Type;

export const RecallHit = Schema.Struct({
  kind: Schema.Literals(["post", "entity"]),
  id: Schema.String,
  score: Schema.Number,
  snippet: Schema.String,
  name: Schema.optionalKey(Schema.String),
  type: Schema.optionalKey(EntityType),
  authorHandle: Schema.optionalKey(Schema.String),
});
export type RecallHit = typeof RecallHit.Type;

export const RecallResult = Schema.Struct({
  query: Schema.String,
  hits: Schema.Array(RecallHit),
});
export type RecallResult = typeof RecallResult.Type;

export const ProjectCatalogEntry = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  path: Schema.String,
  summary: Schema.String,
  lastCommit: Schema.optionalKey(Schema.String),
  aliases: Schema.Array(Schema.String),
});
export type ProjectCatalogEntry = typeof ProjectCatalogEntry.Type;

export const MemorySnapshot = Schema.Struct({
  entities: Schema.Array(EntityView),
  catalog: Schema.Array(ProjectCatalogEntry),
});
export type MemorySnapshot = typeof MemorySnapshot.Type;

export const RememberRequest = Schema.Struct({
  sourcePostId: Schema.optionalKey(Schema.String),
  type: EntityType,
  name: Schema.String.check(Schema.isMinLength(1)).check(Schema.isMaxLength(120)),
  summary: Schema.String.check(Schema.isMinLength(1)).check(Schema.isMaxLength(2000)),
  links: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        rel: Rel,
        entity: Schema.String.check(Schema.isMinLength(1)),
      }),
    ),
  ),
});
export type RememberRequest = typeof RememberRequest.Type;

export function aliasesForProject(name: string): string[] {
  const aliases = new Set<string>();
  const add = (s: string) => {
    const t = s.trim();
    if (t) aliases.add(t.toLowerCase());
  };
  add(name);
  if (name.endsWith(".ai")) add(name.slice(0, -3));
  if (name.endsWith(".dev")) add(name.slice(0, -4));
  add(name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, ""));
  return [...aliases];
}

/** Pick a single project when the query clearly names it. Conservative: unique best alias/name hit, or null. */
export function matchProject(query: string, projects: ReadonlyArray<ProjectCatalogEntry>): ProjectCatalogEntry | null {
  const selected = query.match(/^\[([^\]\n]+)\]\s/);
  if (selected) return projects.find(p => p.name.toLowerCase() === selected[1]!.toLowerCase()) ?? null;
  const tokens = tokenize(query);
  if (!tokens.length || !projects.length) return null;
  const tokenSet = new Set(tokens);
  const scored: Array<{ p: ProjectCatalogEntry; score: number }> = [];
  for (const p of projects) {
    const names = new Set([p.name.toLowerCase(), ...p.aliases.map((a) => a.toLowerCase())]);
    let score = 0;
    for (const n of names) {
      if (tokenSet.has(n)) score = Math.max(score, n === p.name.toLowerCase() ? 4 : 3);
      else if (n.includes(" ") && query.toLowerCase().includes(n)) score = Math.max(score, 3);
    }
    if (score) scored.push({ p, score });
  }
  if (!scored.length) return null;
  scored.sort((a, b) => b.score - a.score || a.p.name.length - b.p.name.length);
  const best = scored[0]!;
  const tied = scored.filter((s) => s.score === best.score);
  if (tied.length > 1) {
    // A short shared token like a prefix must not pick among siblings.
    return null;
  }
  return best.p;
}

export function tokenize(query: string): string[] {
  return (query.toLowerCase().match(/[a-z0-9][a-z0-9_.-]{1,}/g) ?? []).filter((t) => !STOP.has(t));
}

const STOP = new Set([
  "the", "and", "for", "with", "from", "that", "this", "what", "when", "where", "which", "into", "about",
  "have", "has", "had", "was", "were", "are", "been", "being", "you", "your", "our", "any", "all",
  "lately", "recent", "recently", "please", "just", "like", "need", "wants", "want", "does", "did",
  "how", "why", "who", "can", "could", "would", "should", "its", "it's", "in", "on", "of", "to", "or",
]);

export function formatProjectCatalog(projects: ReadonlyArray<ProjectCatalogEntry>, limit = 40): string {
  if (!projects.length) return "(no projects indexed)";
  const rows = projects.slice(0, limit).map((p) => {
    const when = p.lastCommit ? p.lastCommit.slice(0, 10) : "unknown";
    const summary = p.summary.replace(/\s+/g, " ").slice(0, 100);
    return `- ${p.name}  ${p.path}  ${when}${summary ? `  ${summary}` : ""}`;
  });
  const more = projects.length > limit ? `\n  (${projects.length - limit} more)` : "";
  return rows.join("\n") + more;
}

export function formatRecallForPrompt(hits: ReadonlyArray<RecallHit>, limit = 5): string {
  if (!hits.length) return "(no recalled memory)";
  return hits
    .slice(0, limit)
    .map((h) => {
      const label = h.kind === "entity" ? `${h.type ?? "entity"} ${h.name ?? h.id}` : `post ${h.id}${h.authorHandle ? ` @${h.authorHandle}` : ""}`;
      return `- ${label}: ${h.snippet.replace(/\s+/g, " ").slice(0, 180)}`;
    })
    .join("\n");
}

export function parseLinkFlag(raw: string): { rel: Rel; entity: string } {
  const i = raw.indexOf(":");
  if (i <= 0) throw new Error(`--link must be rel:entity (e.g. about:project:acme.ai), got ${raw}`);
  const rel = raw.slice(0, i);
  const entity = raw.slice(i + 1);
  if (!RELS.includes(rel as Rel)) throw new Error(`unknown rel '${rel}'; use ${RELS.join(", ")}`);
  if (!entity.trim()) throw new Error("link entity is empty");
  return { rel: rel as Rel, entity: entity.trim() };
}

export function ftsQuery(query: string): string | null {
  const tokens = tokenize(query);
  if (!tokens.length) return null;
  return tokens.map((t) => `"${t.replace(/"/g, "")}"`).join(" OR ");
}
