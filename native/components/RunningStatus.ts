import { UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { Link, Modal, Pressable, SafeArea } from "@effect/ui-native/kit"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"

import { GetAgents } from "../../src/queries/GetAgents.ts"
import { GetFeed } from "../../src/queries/GetFeed.ts"
import { GetPool } from "../../src/queries/Pool.ts"
import { agentsSettingsHref, postHref, profileHref } from "../../src/routes.ts"
import { needsMe } from "../../src/shared/activity.ts"
import type { AgentKind, AgentView } from "../../src/shared/agents.ts"
import { controlLabel } from "../../src/shared/controls.ts"
import type { PoolStatus } from "../../src/shared/pool.ts"
import { ActionButton, colors, PillBadge, rowStyle, StatusDotView } from "../ui/theme.ts"
import { workerLabel } from "./Activity.ts"

const kindLabel: Record<AgentKind, string> = { claude: "Claude", grok: "Grok", codex: "Codex", agy: "agy" }
const modes = { solo: "Solo", auto: "Auto", prefer: "Prefer workers", max: "Max" } as const
const modelLabel = ({ kind, model }: { readonly kind: string; readonly model: string }) =>
  `${kindLabel[kind as AgentKind] ?? kind} · ${model || "CLI default"}`

const viewStatus = (agent: AgentView): string => {
  if (!agent.enabled) return "Off"
  if (agent.needsLogin) return "Needs login"
  if (agent.status === "blocked") return "Blocked"
  if (agent.live && agent.status === "working") return "Working"
  if (agent.live) return "Idle"
  return "Offline"
}

export const PoolCardView = <M>(
  h: Native.H<M>,
  status: PoolStatus,
  specialists: ReadonlyArray<AgentView>,
  onNavigate?: M,
) => {
  const { primary, pool, jobs, running, slots, entries } = status
  const suspended = status.dispatcher && status.dispatcher !== "online"
  const available = suspended ? [] : entries.filter((e) => e.enabled && e.available > 0)

  return h.view
    .style({
      borderRadius: 16,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      overflow: "hidden",
    })
    .children(
      h.view
        .style({
          ...rowStyle,
          justifyContent: "space-between",
          paddingHorizontal: 14,
          paddingVertical: 12,
          borderBottomWidth: 1,
          borderColor: colors.border,
        })
        .children(
          h.text.style({ color: colors.ink, fontSize: 16, fontWeight: "800" }).children("Execution pool"),
          Link(h, { href: agentsSettingsHref, ...(onNavigate ? { onPress: onNavigate } : {}) }).children(
            h.text.style({ color: colors.accent, fontSize: 13, fontWeight: "700" }).children("Configure"),
          ),
        ),
      h.view.style({ padding: 14, borderBottomWidth: 1, borderColor: colors.border, gap: 4 }).children(
        h.view.style({ ...rowStyle, justifyContent: "space-between" }).children(
          h.text.style({ color: colors.ink, fontSize: 14, fontWeight: "700" }).children("Primary"),
          PillBadge(h, modes[pool.mode], { bg: colors.accentBg, fg: colors.accent }),
        ),
        h.text.style({ color: colors.muted, fontSize: 13 }).children(modelLabel(primary)),
      ),
      h.view.style({ padding: 14, borderBottomWidth: 1, borderColor: colors.border, gap: 6 }).children(
        h.view.style({ ...rowStyle, justifyContent: "space-between" }).children(
          h.text.style({ color: colors.ink, fontSize: 14, fontWeight: "700" }).children("Working"),
          h.text
            .style({ color: running ? colors.emerald : colors.muted, fontSize: 13, fontWeight: "700" })
            .children(`${running} / ${pool.maxWorkers}`),
        ),
        jobs.length === 0
          ? h.text.style({ color: colors.muted, fontSize: 13 }).children("No workers running")
          : null,
        ...jobs.map((job) => {
          const inner = h.view.style({ gap: 2, paddingVertical: 4 }).children(
            h.text.style({ color: colors.ink, fontSize: 13, fontWeight: "600" }).children(job.assignment),
            h.text.style({ color: colors.muted, fontSize: 12 }).children(`${job.entry} · ${modelLabel(job)}`),
          )
          return job.parentId
            ? Link(h, { href: postHref(job.parentId), ...(onNavigate ? { onPress: onNavigate } : {}) })
                .key(job.id)
                .children(inner)
            : h.view.key(job.id).children(inner)
        }),
      ),
      h.view.style({ padding: 14, gap: 6 }).children(
        h.view.style({ ...rowStyle, justifyContent: "space-between" }).children(
          h.text.style({ color: colors.ink, fontSize: 14, fontWeight: "700" }).children("Available"),
          h.text
            .style({ color: colors.muted, fontSize: 13 })
            .children(suspended ? "Paused" : `${slots} slot${slots === 1 ? "" : "s"}`),
        ),
        suspended
          ? h.text
              .style({ color: colors.muted, fontSize: 13 })
              .children(
                status.dispatcher === "dry"
                  ? "Demo mode"
                  : status.dispatcher === "connecting"
                    ? "Connecting…"
                    : "Dispatcher offline",
              )
          : null,
        !suspended && !slots
          ? h.text
              .style({ color: colors.muted, fontSize: 13 })
              .children(
                pool.mode === "solo"
                  ? "Solo mode · Primary only"
                  : !entries.some((e) => e.enabled)
                    ? "No worker models enabled"
                    : "No free slots",
              )
          : null,
        ...available.map((e) =>
          h.view
            .key(e.id)
            .style({ ...rowStyle, justifyContent: "space-between" })
            .children(
              h.text.style({ color: colors.muted, fontSize: 13 }).children(modelLabel(e)),
              h.text.style({ color: colors.ink, fontSize: 13, fontWeight: "600" }).children(`× ${e.available}`),
            ),
        ),
      ),
      specialists.length > 0
        ? h.view.style({ borderTopWidth: 1, borderColor: colors.border, padding: 14, gap: 8 }).children(
            h.text
              .style({ color: colors.ink, fontSize: 14, fontWeight: "700" })
              .children(`Specialists · ${specialists.length}`),
            ...specialists.map((agent) =>
              h.view.key(agent.handle).style({ gap: 2 }).children(
                Link(h, { href: profileHref(agent.handle), ...(onNavigate ? { onPress: onNavigate } : {}) })
                  .style({ ...rowStyle, gap: 10, paddingVertical: 4, opacity: agent.enabled ? 1 : 0.6 })
                  .children(
                    h.view
                      .style({
                        width: 34,
                        height: 34,
                        borderRadius: 17,
                        backgroundColor: `${agent.color}33`,
                        alignItems: "center",
                        justifyContent: "center",
                      })
                      .children(h.text.style({ fontSize: 16 }).children(agent.avatar)),
                    h.view.style({ flex: 1 }).children(
                      h.view.style({ ...rowStyle, gap: 6 }).children(
                        h.text.style({ color: colors.ink, fontSize: 14, fontWeight: "700" }).children(agent.name),
                        PillBadge(h, kindLabel[agent.kind]),
                      ),
                      h.text
                        .style({ color: colors.muted, fontFamily: "Menlo", fontSize: 11 })
                        .children(
                          agent.effectiveRuntime === "session"
                            ? `session${agent.sessionTurns ? ` · ${agent.sessionTurns}t` : ""}`
                            : agent.effectiveRuntime === "t3"
                              ? "T3"
                              : `hc ${agent.hcName}`,
                        ),
                    ),
                    h.view.style({ ...rowStyle, gap: 5 }).children(
                      StatusDotView(
                        h,
                        agent.live && agent.status === "working" ? "working" : agent.enabled ? "idle" : "offline",
                        7,
                      ),
                      h.text
                        .style({
                          color: agent.needsLogin
                            ? colors.amber
                            : agent.live && agent.status === "working"
                              ? colors.emerald
                              : colors.muted,
                          fontSize: 12,
                          fontWeight: "600",
                        })
                        .children(viewStatus(agent)),
                    ),
                  ),
                agent.t3Url
                  ? Link(h, { href: agent.t3Url })
                      .style({ paddingLeft: 44, paddingBottom: 4 })
                      .children(
                        h.text.style({ color: colors.accent, fontSize: 12, fontWeight: "600" }).children("Open in T3 ↗"),
                      )
                  : null,
              ),
            ),
          )
        : null,
    )
}

const Msg = UiSchema.TaggedEnum({ Toggle: {}, Close: {} })

export const RunningStatus = Native.component({
  name: "RunningStatus",
  model: Schema.Struct({ open: Schema.Boolean }),
  message: Msg,
  queries: {
    pool: { query: GetPool, args: () => ({}) },
    feed: { query: GetFeed, args: () => ({}) },
    roster: { query: GetAgents, args: () => ({}) },
  },
}).make({
  init: () => ({ open: false }),
  update: {
    Toggle: ($) => $.evolve({ open: !$.model.open }),
    Close: ($) => $.evolve({ open: false }),
  },
  view: (h, model) =>
    AsyncResult.match(h.queries.feed, {
      onInitial: () => h.text.style({ color: colors.muted, fontSize: 12 }).children("Checking…"),
      onFailure: () => h.text.style({ color: colors.amber, fontSize: 12 }).children("Offline"),
      onSuccess: ({ value }) => {
        const tasks = value.filter(({ activity: a }) => a.running ?? a.status === "Working")
        const pending = value.filter((row) => needsMe(row.activity))
        const busy = tasks.length > 0
        const mode = AsyncResult.isSuccess(h.queries.pool) ? h.queries.pool.value.dispatcher : undefined
        const idle = mode === "offline" ? "Offline" : mode === "connecting" ? "Connecting…" : "Idle"
        const label = pending.length
          ? `${pending.length} waiting${busy ? ` · ${tasks.length} run` : ""}`
          : busy
            ? `${tasks.length} running`
            : idle
        const pillBg = pending.length ? colors.amberBg : busy ? colors.emeraldBg : colors.surfaceAlt
        const pillFg = pending.length ? colors.amberSoft : busy ? colors.emerald : colors.muted
        const specialists = AsyncResult.isSuccess(h.queries.roster) ? h.queries.roster.value.agents : []

        return h.view.children(
          Pressable(h, {
            onPress: Msg.Toggle(),
            props: { pressedStyle: { opacity: 0.7 } },
          })
            .style({
              ...rowStyle,
              gap: 6,
              borderRadius: 999,
              backgroundColor: pillBg,
              paddingHorizontal: 10,
              paddingVertical: 6,
            })
            .children(
              h.view.style({ width: 7, height: 7, borderRadius: 4, backgroundColor: pillFg }),
              h.text.style({ color: pillFg, fontSize: 12, fontWeight: "700" }).children(label),
            ),
          model.open
            ? Modal(h, { onRequestClose: Msg.Close(), animationType: "slide" }).children(
                SafeArea(h).style({ flex: 1, backgroundColor: colors.bg }).children(
                  h.view
                    .style({
                      ...rowStyle,
                      justifyContent: "space-between",
                      paddingHorizontal: 16,
                      paddingVertical: 14,
                      borderBottomWidth: 1,
                      borderColor: colors.border,
                    })
                    .children(
                      h.text.style({ color: colors.ink, fontSize: 18, fontWeight: "800" }).children("Live status & pool"),
                      ActionButton(h, { label: "Done", variant: "ghost", compact: true, onPress: Msg.Close() }),
                    ),
                  h.scroll.style({ flex: 1 }).children(
                    h.view.style({ padding: 14, gap: 12 }).children(
                      ...pending.map(({ post, activity: a }) =>
                        Link(h, { href: postHref(a.preview?.id ?? post.id), onPress: Msg.Close() })
                          .key(`pending-${post.id}`)
                          .style({
                            borderRadius: 14,
                            borderWidth: 1,
                            borderColor: colors.amber,
                            backgroundColor: colors.amberBg,
                            padding: 12,
                            gap: 4,
                          })
                          .children(
                            h.text
                              .style({ color: colors.amberSoft, fontSize: 13, fontWeight: "700" })
                              .children(a.status === "Failed" ? "Review failure" : `Answer @${a.preview?.handle ?? "agent"}`),
                            h.text
                              .style({ color: colors.ink, fontSize: 14 })
                              .prop("numberOfLines", 3)
                              .children(a.preview?.body ?? post.body),
                          ),
                      ),
                      !pending.length && !busy
                        ? h.view
                            .style({
                              borderRadius: 14,
                              borderWidth: 1,
                              borderColor: colors.border,
                              backgroundColor: colors.surface,
                              padding: 14,
                            })
                            .children(
                              h.text
                                .style({ color: colors.muted, fontSize: 14 })
                                .children(
                                  mode === "offline"
                                    ? "Dispatcher offline. Run pnpm dispatcher on the host."
                                    : "No tasks running right now.",
                                ),
                            )
                        : null,
                      ...tasks.map(({ post, activity: a }) => {
                        const workers = a.workers.filter((w) => w.status === "running")
                        const steps = a.steps.filter((s) => s.status === "running")
                        const request = a.request || post.body
                        return Link(h, { href: postHref(post.id), onPress: Msg.Close() })
                          .key(post.id)
                          .style({
                            borderRadius: 14,
                            borderWidth: 1,
                            borderColor: colors.border,
                            backgroundColor: colors.surface,
                            padding: 12,
                            gap: 6,
                          })
                          .children(
                            h.view.style({ ...rowStyle, justifyContent: "space-between" }).children(
                              h.text
                                .style({ color: colors.emerald, fontSize: 14, fontWeight: "700" })
                                .children(a.owner ? `@${a.owner}` : "Running"),
                              h.text.style({ color: colors.accent, fontSize: 12, fontWeight: "600" }).children("Open thread →"),
                            ),
                            h.text
                              .style({ color: colors.ink, fontSize: 14, lineHeight: 20 })
                              .prop("numberOfLines", 2)
                              .children(controlLabel(request)),
                            a.minutesLeft !== undefined
                              ? h.text
                                  .style({ color: colors.amber, fontSize: 12 })
                                  .children(
                                    a.minutesLeft ? `Primary time limit in ${a.minutesLeft} min` : "Primary is finishing up",
                                  )
                              : a.stalled
                                ? h.text.style({ color: colors.amber, fontSize: 12 }).children("No update for 15+ min")
                                : null,
                            a.preview && a.preview.body !== request
                              ? h.text
                                  .style({ color: colors.muted, fontSize: 13 })
                                  .prop("numberOfLines", 2)
                                  .children(a.preview.body)
                              : null,
                            steps.length > 0
                              ? h.text
                                  .style({ color: colors.muted, fontSize: 12 })
                                  .children(steps.map((s) => `Step ${s.index} · @${s.handle}`).join(" / "))
                              : null,
                            ...workers.map((w) =>
                              h.view
                                .key(w.id)
                                .style({ borderLeftWidth: 2, borderColor: colors.emerald, paddingLeft: 8, gap: 2 })
                                .children(
                                  h.text.style({ color: colors.muted, fontSize: 12 }).children(workerLabel(w)),
                                  w.assignment
                                    ? h.text
                                        .style({ color: colors.ink, fontSize: 12 })
                                        .prop("numberOfLines", 2)
                                        .children(w.assignment)
                                    : null,
                                ),
                            ),
                          )
                      }),
                      AsyncResult.isSuccess(h.queries.pool)
                        ? PoolCardView(h, h.queries.pool.value, specialists, Msg.Close())
                        : null,
                    ),
                  ),
                ),
              )
            : null,
        )
      },
    }),
})
