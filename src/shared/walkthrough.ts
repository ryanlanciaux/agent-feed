import { stripCodeAndQuotes } from "./plan.ts";

export const WALKTHROUGH_REQUEST = "Show me how this works";

function normalizeRequest(text: string): string {
  return text.trim().replace(/^(?:\[[^\]\n]+\]\s*|@[\w-]+[, ]+)+/, "")
    .replace(/\s+/g, " ").replace(/^(?:(?:can|could|would|will) you )?(?:please )?/i, "");
}

function diagramSubject(text: string): string | undefined {
  const request = normalizeRequest(text);
  if (/^diagram (?:this|that|it|the|how|our)\b/i.test(request)) return request.slice(8);
  const verb = /^(?:give|show|draw|make|create|generate|build|sketch) (?:me )?(?:a |an |the )?/i;
  if (!verb.test(request)) return;
  const rest = request.replace(verb, "");
  const noun = /^(?:(?:simple|quick|flow|sequence|architecture) )?diagram\b/i;
  if (!noun.test(rest)) return;
  const subject = rest.replace(noun, "").trim();
  if (/^(?:please)?[.!?, ]*$/i.test(subject)) return "";
  if (/^(?:of|for|showing|explaining)\b|^:/i.test(subject)) return subject.replace(/^(?:of|for|showing|explaining)\b|^:/i, "").trim();
}

export function needsWalkthroughSubject(body: string): boolean {
  const text = body.trim().replace(/\s+/g, " ");
  if (text.startsWith("[")) return false;
  if (/^(?:please )?show me how (?:this|that|it) works[.!? ]*$/i.test(text)) return true;
  const subject = diagramSubject(text);
  return subject !== undefined && /^(?:this|that|it)?(?:,? ?please)?[.!? ]*$/i.test(subject);
}

function requestText(body: string): string {
  return stripCodeAndQuotes(body)
    .replace(/"[^"\n]*"|“[^”\n]*”|'show me how this works'/gi, "")
    .replace(/\s+/g, " ");
}

export function diffRequest(body: string): "diff" | "combined" | undefined {
  const text = normalizeRequest(requestText(body))
    .replace(/\boverview of (?:the |this |that |an? )?((?:annotated )?diff)\b/i, "$1 overview");
  const diff = /^(?:(?:give|show|make|create|generate|provide|draw|summarize|explain|annotate) (?:me )?)?(?:(?:an?|the|this|that) )?(?:(?:brief|quick|annotated|git|staged|unstaged) )*diff(?: overview)?(?=$|[.!?,: ]*$| (?:of|for|in|on|from|with|and|please|showing|to|between|against)\b|[,:+&]|[.!?] )/i;
  const parts = text.split(/(?:\s+(?:and(?: then)?|with|plus|[+&])\s+|[,.!]\s+(?:and )?)/i);
  const diagram = (part: string) => diagramSubject(part) !== undefined || /^(?:an? |the )?(?:simple |sequence )?diagram\b/i.test(part);
  if (diff.test(parts[0]!)) return parts.slice(1).some(diagram) ? "combined" : "diff";
  if (diagram(parts[0]!) && parts.slice(1).some(part => diff.test(part))) return "combined";
}

export function wantsWalkthrough(body: string): boolean {
  const text = requestText(body);
  return diffRequest(body) !== undefined || diagramSubject(text) !== undefined || (/\bshow me how (?:this|that|it) works\b/i.test(text)
    && !/\b(?:don['’]t|do not|never|no need to) (?:please )?show me how/i.test(text));
}
