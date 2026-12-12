import type { ProjectCatalogEntry, RememberRequest } from "../src/shared/ontology.ts";
import { matchProject } from "../src/shared/ontology.ts";
import type { FeedClient } from "./client.ts";

export interface DistilledMemory {
  readonly facts: ReadonlyArray<RememberRequest>;
  readonly noteLines: ReadonlyArray<string>;
  readonly summaryLine: string;
}

const PREF_PATTERNS: ReadonlyArray<{ re: RegExp; type: "decision" | "fact"; label: string }> = [
  { re: /\b(?:always|never|from now on|make sure to|don't ever|do not ever|prefer)\s+([^.!?\n]{8,180})/i, type: "decision", label: "Preference" },
  { re: /\b(?:remember that|note that|keep in mind|fyi:)\s+([^.!?\n]{8,200})/i, type: "fact", label: "Note" },
  { re: /\b(?:we decided|decision:|let's use|switched to|standardized on)\s+([^.!?\n]{8,180})/i, type: "decision", label: "Decision" },
];

function cleanLine(text: string, max = 180): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

function shortSlugName(prefix: string, body: string): string {
  const words = body
    .replace(/[^A-Za-z0-9\s-]/g, " ")
    .trim()
    .split(/\s+/)
    .slice(0, 6)
    .join(" ");
  return `${prefix}: ${words || "update"}`.slice(0, 100);
}

/**
 * Deterministic, zero-cost memory distiller that runs after turns and completed threads.
 * Captures explicit user preferences/decisions, durable outcomes, and a compact rolling session summary line.
 */
export function extractMemoryFromExchange(input: {
  readonly userText: string;
  readonly assistantText?: string;
  readonly catalog?: ReadonlyArray<ProjectCatalogEntry>;
  readonly postId?: string;
}): DistilledMemory {
  const facts: RememberRequest[] = [];
  const noteLines: string[] = [];
  const project = input.catalog?.length ? matchProject(`${input.userText}\n${input.assistantText ?? ""}`, input.catalog) : null;
  const projectLinks = project ? [{ rel: "about" as const, entity: project.id }] : undefined;

  const seen = new Set<string>();
  const scan = (text: string, source: "user" | "assistant") => {
    for (const pat of PREF_PATTERNS) {
      const m = text.match(pat.re);
      if (!m) continue;
      const snippet = cleanLine(m[0], 240);
      const key = snippet.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      // Only auto-create entities from explicit user directives or clear "Decision:" lines from agents
      if (source === "user" || /^decision:/i.test(m[0])) {
        facts.push({
          type: pat.type,
          ...(input.postId ? { sourcePostId: input.postId } : {}),
          name: shortSlugName(pat.label, m[1] ?? snippet),
          summary: snippet,
          ...(projectLinks ? { links: projectLinks } : {}),
        });
        noteLines.push(`- ${snippet}${project ? ` (${project.name})` : ""}`);
      }
    }
  };

  scan(input.userText, "user");
  if (input.assistantText) scan(input.assistantText, "assistant");

  const u = cleanLine(input.userText, 120);
  const a = input.assistantText ? cleanLine(input.assistantText, 140) : "";
  const summaryLine = a ? `User: ${u} → Reply: ${a}` : `User: ${u}`;
  return { facts, noteLines, summaryLine };
}

/** Fold a new turn summary line into a rolling session summary (capped to keep prompts crisp). */
export function rollSessionSummary(previous: string, nextLine: string, maxLines = 12): string {
  const lines = previous
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const formatted = nextLine.startsWith("- ") ? nextLine : `- ${nextLine}`;
  if (lines[lines.length - 1] === formatted) return lines.join("\n");
  lines.push(formatted);
  return lines.slice(-maxLines).join("\n").slice(-3500);
}

/** Persist distilled facts and working-memory notes through the Feed API (best-effort, never throws). */
export async function persistDistilledMemory(
  client: FeedClient,
  handle: string,
  distilled: DistilledMemory,
): Promise<void> {
  for (const fact of distilled.facts) {
    await client.remember(fact).catch(() => {});
  }
  for (const line of distilled.noteLines) {
    await client.appendNote(handle, line).catch(() => {});
  }
}
