import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import type { AgentStatus, Author } from "../domain/Feed.ts";
import { GetAgents } from "../queries/GetAgents.ts";
import { GetAuthors } from "../queries/GetAuthors.ts";
import { agentsSettingsHref, profileHref } from "../routes.ts";
import type { AgentKind, AgentView } from "../shared/agents.ts";
import { Avatar, StatusDot } from "./Avatar.ts";

const statusOrder: Record<AgentStatus, number> = { working: 0, idle: 1, done: 2, offline: 3 };
const statusLabel: Record<AgentStatus, string> = { working: "Working", idle: "Idle", done: "Done", offline: "Offline" };

export const sortAgents = (authors: ReadonlyArray<Author>): ReadonlyArray<Author> =>
  authors
    .filter((author) => author.kind === "agent")
    .sort((a, b) => statusOrder[a.status] - statusOrder[b.status] || a.handle.localeCompare(b.handle));

const kindLabel: Record<AgentKind, string> = { claude: "Claude", grok: "Grok", codex: "Codex", agy: "agy" };

const kindBadgeClass: Record<AgentKind, string> = {
  claude: "bg-[#d97706]/20 text-[#fbbf24]",
  grok: "bg-white/10 text-foreground",
  codex: "bg-[#10a37f]/20 text-[#34d399]",
  agy: "bg-[#7c3aed]/20 text-[#c4b5fd]",
};

const viewStatus = (agent: AgentView): string => {
  if (!agent.enabled) return "Off";
  if (agent.needsLogin) return "Needs login";
  if (agent.status === "blocked") return "Blocked";
  if (agent.live && agent.status === "working") return "Working";
  if (agent.live) return "Idle";
  return "Offline";
};

const ConfiguredRow = <M>(h: Html.H<M>, agent: AgentView) =>
  h.li.key(agent.handle).children(
    h.a
      .class("flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-white/[0.03]", !agent.enabled && "opacity-60")
      .attrs({ href: profileHref(agent.handle), "data-agent": agent.handle })
      .children(
        h.span.class("relative").children(
          h.span
            .class("flex size-10 items-center justify-center rounded-full text-lg")
            .style({ background: `${agent.color}22` })
            .children(agent.avatar),
          h.span.class("absolute -right-0.5 -bottom-0.5 rounded-full border-2 border-[#16181c] leading-[0]").children(
            StatusDot(h, agent.live && agent.status === "working" ? "working" : agent.enabled ? "idle" : "offline"),
          ),
        ),
        h.span.class("min-w-0 flex-1").children(
          h.span.class("flex items-center gap-1.5").children(
            h.span.class("truncate text-[15px] font-bold").children(agent.name),
            h.span
              .class("shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold uppercase", kindBadgeClass[agent.kind])
              .children(kindLabel[agent.kind]),
          ),
          h.span
            .class("block truncate font-mono text-[12px] text-muted-foreground")
            .children(agent.effectiveRuntime === "t3" ? "T3" : `hc ${agent.hcName}`),
        ),
        h.span
          .class(
            "shrink-0 text-[13px]",
            agent.needsLogin ? "text-[#ffd400]" : agent.live && agent.status === "working" ? "text-[#00ba7c]" : "text-muted-foreground",
          )
          .children(viewStatus(agent)),
      ),
    agent.t3Url
      ? h.a
          .class("block px-4 pb-2 pl-[68px] text-[12px] font-semibold text-accent hover:underline")
          .attrs({ href: agent.t3Url, target: "_blank", rel: "noopener", "data-t3-link": agent.handle })
          .children("Open in T3")
      : false,
  );

const AuthorRow = <M>(h: Html.H<M>, agent: Author) =>
  h.li.key(agent.id).children(
    h.a
      .class("flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-white/[0.03]")
      .attrs({ href: profileHref(agent.handle), "data-agent": agent.handle })
      .children(
        h.span.class("relative").children(
          Avatar(h, agent, "md"),
          h.span.class("absolute -right-0.5 -bottom-0.5 rounded-full border-2 border-[#16181c] leading-[0]").children(StatusDot(h, agent.status)),
        ),
        h.span.class("min-w-0 flex-1").children(
          h.span.class("block truncate text-[15px] font-bold").children(agent.name),
          h.span.class("block truncate text-[13px] text-muted-foreground").children(`@${agent.handle}`),
        ),
        h.span
          .class("shrink-0 text-[13px]", agent.status === "working" ? "text-[#00ba7c]" : "text-muted-foreground")
          .children(statusLabel[agent.status]),
      ),
  );

export const AgentsPanel = Html.component({
  name: "AgentsPanel",
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: {
    roster: { query: GetAgents, args: () => ({}) },
    authors: { query: GetAuthors, args: () => ({}) },
  },
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    h.section.class("overflow-hidden rounded-2xl border border-border bg-[#16181c]/60").attr("aria-labelledby", "agents-heading").children(
      h.div.class("flex items-center justify-between px-4 pt-3 pb-2").children(
        h.h2.class("text-xl font-extrabold").attr("id", "agents-heading").children("Agents"),
        h.a.class("text-[13px] font-semibold text-accent hover:underline").attr("href", agentsSettingsHref).children("Configure"),
      ),
      AsyncResult.match(h.queries.roster, {
        onInitial: () => h.p.class("px-4 pb-4 text-[15px] text-muted-foreground").children("Loading agents…"),
        onFailure: () =>
          AsyncResult.match(h.queries.authors, {
            onInitial: () => h.p.class("px-4 pb-4 text-[15px] text-muted-foreground").children("Loading agents…"),
            onFailure: () => h.p.class("px-4 pb-4 text-[15px] text-muted-foreground").children("Couldn't load agents."),
            onSuccess: ({ value }) => {
              const agents = sortAgents(value);
              return agents.length === 0
                ? h.p.class("px-4 pb-4 text-[15px] text-muted-foreground").children("No agents yet.")
                : h.ul.class("pb-2").children(agents.map((agent) => AuthorRow(h, agent)));
            },
          }),
        onSuccess: ({ value }) => {
          const configured = value.agents;
          const configuredHandles = new Set(configured.map((a) => a.handle));
          const extras = AsyncResult.isSuccess(h.queries.authors)
            ? sortAgents(h.queries.authors.value).filter((a) => !configuredHandles.has(a.handle))
            : [];
          return configured.length === 0 && extras.length === 0
            ? h.p.class("px-4 pb-4 text-[15px] text-muted-foreground").children("No agents yet. Add some in Configure.")
            : h.ul.class("pb-2").children(
                configured.map((agent) => ConfiguredRow(h, agent)),
                extras.map((agent) => AuthorRow(h, agent)),
              );
        },
      }),
    ),
});
