import type { Html } from "@effect/ui/html";

import { type AgentStatus, type Author, initials } from "../domain/Feed.ts";

const sizes = {
  sm: "size-8 text-sm",
  md: "size-10 text-lg",
  lg: "size-12 text-xl",
  xl: "size-28 text-5xl border-4 border-background",
  story: "size-[3.75rem] text-xl",
} as const;

const isEmoji = (text: string): boolean => /\p{Extended_Pictographic}/u.test(text);

export const statusTone: Record<AgentStatus, string> = {
  working: "bg-[#00ba7c] status-pulse",
  idle: "bg-[#ffd400]",
  done: "bg-accent",
  offline: "bg-muted-foreground/60",
};

export const StatusDot = <M>(h: Html.H<M>, status: AgentStatus, className = "size-2.5") =>
  h.span
    .class("inline-block shrink-0 rounded-full", className, statusTone[status])
    .attrs({ role: "img", "aria-label": status, title: status });

export const Avatar = <M>(h: Html.H<M>, author: Author, size: keyof typeof sizes = "md") => {
  const glyph = author.avatar.trim();
  const label = glyph !== "" && (isEmoji(glyph) || glyph.length <= 2) ? glyph : initials(author);
  return h.span
    .class(
      "relative inline-flex shrink-0 select-none items-center justify-center rounded-full font-semibold text-white",
      sizes[size],
    )
    .style({ backgroundColor: author.color || "#333639" })
    .attr("aria-hidden", "true")
    .children(label);
};

export const AgentBadge = <M>(h: Html.H<M>) =>
  h.span
    .class("rounded-[4px] border border-accent/50 px-1 py-px text-[11px] font-medium leading-none tracking-wide text-accent uppercase")
    .children("agent");
