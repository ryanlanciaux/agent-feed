import { Schema } from "effect";
import { ExplainerSection, ExplainerStep } from "./explainer.ts";

const Markdown = Schema.Struct({ type: Schema.Literal("markdown"), text: Schema.String });
const Gallery = Schema.Struct({ type: Schema.Literal("gallery") });
const Todo = Schema.Struct({ type: Schema.Literal("todo"), id: Schema.String });
const NewList = Schema.Struct({ type: Schema.Literal("todo"), title: Schema.String, items: Schema.Array(Schema.String) });
const Diagram = Schema.Struct({
  type: Schema.Literal("diagram"), title: Schema.String, summary: Schema.String, steps: Schema.Array(ExplainerStep),
});
const Diff = Schema.Struct({ type: Schema.Literal("diff"), sections: Schema.Array(ExplainerSection) });
export const ReplyBlock = Schema.Union([Markdown, Gallery, Todo, Diff, Diagram]);
export type ReplyBlock = typeof ReplyBlock.Type;
export const BlockInput = Schema.Union([ReplyBlock, NewList]);
export type BlockInput = typeof BlockInput.Type;

// A list declaration records tasks. It never grants permission to execute them.
export function personalList(body: string): BlockInput | undefined {
  const text = body.trim().replace(/^\[[^\]\n]+\]\s*/, "");
  const match = /^(?:here(?:['’]s| is| are) |this is )?my to[ -]?do(?: ?list|s)(?: for ([^:.\n]{1,80}))?\s*(?:[:.\n–—-]\s*([\s\S]*))?$/i.exec(text);
  if (!match) return;
  const raw = match[2]?.trim() ?? "";
  const items = raw.split(/[;\n]/.test(raw) ? /[;\n]+/ : /,\s+(?:and\s+)?/i)
    .map(s => s.trim().replace(/^(?:[-*•]|\d+[.)])\s+/, "").replace(/^\[ \]\s*/, "").trim()).filter(Boolean);
  return { type: "todo", title: match[1] ? "To-do list for " + match[1].trim() : "My to-do list", items };
}

export function todoQuestion(text: string) {
  if (/\b(?:diagram|diff|implement|build|refactor)\b/i.test(text)) return false;
  return /^(?:what(?:['’]s| is| are| did)|where(?:['’]s| is| are)|(?:can you )?(?:show|find|recall|pull up|open|list|remind me))\b/i.test(text.trim())
    && /\b(?:to[ -]?do(?: ?lists?|s)?|my tasks|my lists?|my checklist)\b/i.test(text);
}

export const SavedItems = Schema.Array(Schema.Struct({
  id: Schema.String, title: Schema.String, kind: Schema.String, pinned: Schema.Boolean, createdAt: Schema.String,
}));
