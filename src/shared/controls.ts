import { todoQuestion } from "./blocks.ts";
import { Schema } from "effect";

export const Target = Schema.Struct({
  parentId: Schema.String,
  handle: Schema.String,
  kind: Schema.Literals(["turn", "terminal", "message", "plan", "held", "paused"]),
});
export type Target = typeof Target.Type;

export function command(text: string) {
  const match = /^\/(steer|pause|resume|stop|hold|release|handoff) @([a-z][a-z0-9_-]*)(?:\s+([\s\S]+))?$/i.exec(text.trim());
  return match ? { action: match[1]!.toLowerCase(), handle: match[2]!.toLowerCase(), note: match[3]?.trim() ?? "" } : null;
}

export function controlLabel(text: string) {
  const cmd = command(text);
  if (!cmd) return text;
  const label: Record<string, string> = {
    pause: "Pause", stop: "Stop", resume: "Resume", steer: "New direction for", handoff: "Hand off to",
    hold: "Pause next steps", release: "Resume plan",
  };
  return label[cmd.action] + (["hold", "release"].includes(cmd.action) ? "" : " @" + cmd.handle)
    + (cmd.note ? "\n" + cmd.note : "");
}

export const pauseMarker = (handle: string) => `Paused @${handle}. Resume from the thread to continue.`;
export function pausedHandle(body: string) {
  const handle = /^Paused @([a-z][a-z0-9_-]*)\./.exec(body)?.[1];
  return handle && body === pauseMarker(handle) ? handle : null;
}

export function recallIntent(text: string): boolean {
  if (todoQuestion(text)) return true;
  return !text.includes("@") && /^(?:where (?:did (?:we|i|you)|is (?:that|the)|are (?:we|the))|where['’]s (?:the|that)|what (?:did (?:we|i|you)|happened to|was the|have we)|(?:can you )?(?:find|locate) (?:my|our|that|the previous)|did (?:we|i|you) (?:already|ever|finish|ship)|i asked (?:for|you)|remind me|when did (?:we|i|you))\b/i.test(text.trim());
}
