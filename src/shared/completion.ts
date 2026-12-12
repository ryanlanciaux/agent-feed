import type { Explainer } from "./explainer.ts";

export function completion(body: string, card?: Explainer) {
  const lines = body.split("\n").map(line => line.replace(/^[-*#\s]+/, "").replaceAll("**", "").trim()).filter(Boolean);
  const read = (label: string) => {
    const re = new RegExp("^" + label + "\\s*[:—–-]\\s*(.+)$", "i");
    return lines.flatMap(line => line.match(re)?.[1] ?? []).join(" · ").slice(0, 300);
  };
  const stats = card?.stats;
  const plan = lines[0] === "Plan finished:" ? lines.filter(line => /^\d+\. @/.test(line)).join(" · ") : "";
  return {
    outcome: (card?.summary || plan || lines[0] || body).slice(0, 300),
    checks: stats?.testsPassed || read("(?:Checks|Tests|Verification)") || "",
    review: read("(?:Review|Risks|Follow-up)") || "",
    files: stats?.filesChanged ?? null,
  };
}
