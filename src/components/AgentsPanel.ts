import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import type { PoolStatus } from "../shared/pool.ts";
import { GetAgents } from "../queries/GetAgents.ts";
import { GetPool } from "../queries/Pool.ts";
import { agentsSettingsHref, postHref, profileHref } from "../routes.ts";
import type { AgentKind, AgentView } from "../shared/agents.ts";
import { StatusDot } from "./Avatar.ts";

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
            .children(
              agent.effectiveRuntime === "session"
                ? `session${agent.sessionTurns ? ` · ${agent.sessionTurns}t` : ""}`
                : agent.effectiveRuntime === "t3"
                  ? "T3"
                  : `hc ${agent.hcName}`,
            ),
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

const modes = { solo: "Solo", auto: "Auto", prefer: "Prefer workers", max: "Max" };
const modelLabel = ({ kind, model }: PoolStatus["primary"]) =>
  `${kindLabel[kind as AgentKind] ?? kind} · ${model || "CLI default"}`;
const muted = "text-[13px] text-muted-foreground";

const Pool = <M>(h: Html.H<M>, status: PoolStatus) => {
  const { primary, pool, jobs, running, slots, entries } = status;
  const suspended = status.dispatcher && status.dispatcher !== "online";
  const available = suspended ? [] : entries.filter(e => e.enabled && e.available > 0);
  return h.div.class("divide-y divide-border px-4 text-sm wrap-anywhere").children(
    h.div.class("py-3").children(
      h.div.class("flex items-center justify-between gap-2").children(
        h.h3.class("font-bold").children("Primary"),
        h.span.class("rounded-full bg-accent/10 px-2 py-0.5 text-xs font-semibold text-accent").children(modes[pool.mode])),
      h.p.class("mt-1").children(modelLabel(primary))),
    h.div.class("py-3").children(
      h.h3.class("mb-1 flex items-center justify-between font-bold").children("Working",
        h.span.class("tabular-nums", running ? "text-emerald-400" : "text-muted-foreground").children(`${running} / ${pool.maxWorkers}`)),
      !jobs.length && h.p.class(muted).children("No workers running"),
      jobs.map(job => {
        const body = [
          h.p.class("font-medium").children(job.assignment),
          h.p.class(muted).children(`${job.entry} · ${modelLabel(job)}`),
        ];
        return job.parentId
          ? h.a.key(job.id).class("block py-1 hover:text-accent").attr("href", postHref(job.parentId)).children(body)
          : h.div.key(job.id).class("py-1").children(body);
      })),
    h.div.class("space-y-1 py-3").children(
      h.h3.class("flex items-center justify-between font-bold").children("Available",
        h.span.class("text-muted-foreground tabular-nums").children(suspended ? "Paused" : `${slots} slot${slots === 1 ? "" : "s"}`)),
      suspended && h.p.class(muted).children(status.dispatcher === "dry" ? "Demo mode" : status.dispatcher === "connecting" ? "Connecting…" : "Dispatcher offline"),
      !suspended && !slots && h.p.class(muted).children(pool.mode === "solo" ? "Solo mode · Primary only" :
        !entries.some(e => e.enabled) ? "No worker models enabled" : "No free slots"),
      available.map(e => h.div.key(e.id).class("flex items-baseline justify-between gap-2").children(
        h.span.class(muted).children(modelLabel(e)),
        h.span.class("shrink-0 tabular-nums").children(`× ${e.available}`)))));
};

export const AgentsPanel = Html.component({
  name: "AgentsPanel",
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: {
    pool: { query: GetPool, args: () => ({}) },
    roster: { query: GetAgents, args: () => ({}) },
  },
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) => {
    const specialists = AsyncResult.isSuccess(h.queries.roster) ? h.queries.roster.value.agents : [];
    return h.section.class("overflow-hidden rounded-2xl border border-border bg-[#16181c]/60").attr("aria-labelledby", "agents-heading").children(
      h.div.class("flex items-center justify-between px-4 pt-3").children(
        h.h2.class("text-xl font-extrabold").attr("id", "agents-heading").children("Execution pool"),
        h.a.class("text-[13px] font-semibold text-accent hover:underline").attr("href", agentsSettingsHref).children("Configure")),
      AsyncResult.match(h.queries.pool, {
        onInitial: () => h.p.class("p-4", muted).children("Loading pool…"),
        onFailure: () => h.p.class("p-4", muted).children("Pool status unavailable."),
        onSuccess: ({ value }) => Pool(h, value),
      }),
      specialists.length > 0 && h.details.class("border-t border-border").children(
        h.summary.class("cursor-pointer px-4 py-3 text-sm font-bold hover:bg-hover").children(`Specialists · ${specialists.length}`),
        h.ul.class("pb-2").children(specialists.map(agent => ConfiguredRow(h, agent)))));
  },
});
