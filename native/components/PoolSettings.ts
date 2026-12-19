import * as Native from "@effect/ui-native/Native"
import { Switch } from "@effect/ui-native/kit"

import {
  needsPrivateTree,
  type DispatcherConfig,
  type ModelsCatalog,
  type PoolConfig,
  type PoolEntry,
} from "../../src/shared/agents.ts"
import { SelectPicker } from "../ui/Picker.ts"
import { ActionButton, colors, rowStyle } from "../ui/theme.ts"
import { ModelPicker } from "./ModelPicker.ts"

const modes = {
  solo: "Solo · Primary only",
  auto: "Auto · Delegate when useful",
  prefer: "Prefer workers",
  max: "Max · Parallelize where possible",
} as const
const reviews = { auto: "As needed", always: "Always", off: "Off" } as const
const providers = { codex: "Codex", claude: "Claude", agy: "agy", grok: "Grok" } as const
const limits = Array.from({ length: 8 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }))

const eligible = (pool: PoolConfig, entry: PoolEntry, primary: DispatcherConfig) =>
  pool.allowMixed || (entry.kind === primary.kind && entry.model === primary.model)

const availability = (pool: PoolConfig, primary: DispatcherConfig) => {
  if (pool.mode === "solo") return "Workers paused in Solo mode"
  const slots = pool.entries.reduce(
    (sum, entry) => sum + (entry.enabled && eligible(pool, entry, primary) ? entry.capacity : 0),
    0,
  )
  const count = Math.min(pool.maxWorkers, slots)
  return count ? `Up to ${count} parallel worker${count === 1 ? "" : "s"}` : "Add or enable a model to use workers"
}

export const PoolSummaryView = <Msg>(
  h: Native.H<Msg>,
  pool: PoolConfig,
  primary: DispatcherConfig,
  edit: Msg,
) =>
  h.view
    .style({
      ...rowStyle,
      justifyContent: "space-between",
      gap: 12,
      borderBottomWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: 16,
      paddingVertical: 14,
    })
    .children(
      h.view.style({ flex: 1, gap: 4 }).children(
        h.text.style({ color: colors.ink, fontSize: 16, fontWeight: "700" }).children("Execution pool"),
        h.text.style({ color: colors.ink, fontSize: 14 }).children(modes[pool.mode]),
        h.text
          .style({ color: colors.muted, fontSize: 13 })
          .children(`${availability(pool, primary)} · Review ${reviews[pool.review].toLowerCase()}`),
        ...(pool.mode !== "solo"
          ? pool.entries
              .filter((e) => e.enabled && eligible(pool, e, primary))
              .map((e) =>
                h.text
                  .key(e.id)
                  .style({ color: colors.ink, fontSize: 13 })
                  .children(`${providers[e.kind]} · ${e.model || "CLI default"} × ${e.capacity}`),
              )
          : []),
      ),
      ActionButton(h, { label: "Edit", variant: "secondary", compact: true, onPress: edit }),
    )

export const PoolSettingsView = <Msg>(
  h: Native.H<Msg>,
  pool: PoolConfig,
  primary: DispatcherConfig,
  catalog: ModelsCatalog,
  disabled: boolean,
  onChange: (pool: PoolConfig) => Msg,
) => {
  const change = (patch: Partial<PoolConfig>) => onChange({ ...pool, ...patch })
  const add = (kind: PoolEntry["kind"]) => {
    let n = 1
    while (pool.entries.some((e) => e.id === `${kind}-${n}`)) n++
    const preferred = { claude: "sonnet", agy: "gemini-4-neon-high", grok: "grok-4.7", codex: "" }[kind]
    const model = catalog[kind].find((m) => m.id === preferred)?.id ?? catalog[kind].find((m) => m.id)?.id ?? ""
    const entry: PoolEntry = { id: `${kind}-${n}`, kind, model, capacity: 1, enabled: true }
    return change({ entries: [...pool.entries, entry] })
  }

  const toggleRow = (label: string, checked: boolean, msg: Msg) =>
    h.view
      .style({
        ...rowStyle,
        justifyContent: "space-between",
        gap: 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface,
        paddingHorizontal: 12,
        paddingVertical: 10,
      })
      .children(
        h.text.style({ color: colors.ink, fontSize: 14, flex: 1 }).children(label),
        Switch(h, {
          props: {
            checked,
            disabled,
            trackColor: { false: colors.border, true: colors.accent },
          },
          onToggle: () => msg,
        }),
      )

  return h.view.style({ gap: 14 }).children(
    h.text.style({ color: colors.ink, fontSize: 18, fontWeight: "800" }).children("Execution pool"),
    SelectPicker(h, {
      key: "pool-mode",
      props: {
        label: "Delegation",
        title: "Delegation mode",
        value: pool.mode,
        disabled,
        options: (Object.keys(modes) as Array<PoolConfig["mode"]>).map((k) => ({ value: k, label: modes[k] })),
      },
      onEmit: { Selected: ({ value }) => change({ mode: value as PoolConfig["mode"] }) },
    }),
    h.view.style({ flexDirection: "row", gap: 10 }).children(
      h.view.style({ flex: 1 }).children(
        SelectPicker(h, {
          key: "pool-max",
          props: {
            label: "Max workers",
            title: "Max workers",
            value: String(pool.maxWorkers),
            disabled,
            options: limits,
          },
          onEmit: { Selected: ({ value }) => change({ maxWorkers: Number(value) }) },
        }),
      ),
      h.view.style({ flex: 1 }).children(
        SelectPicker(h, {
          key: "pool-review",
          props: {
            label: "Review",
            title: "Review policy",
            value: pool.review,
            disabled,
            options: (Object.keys(reviews) as Array<PoolConfig["review"]>).map((k) => ({
              value: k,
              label: reviews[k],
            })),
          },
          onEmit: { Selected: ({ value }) => change({ review: value as PoolConfig["review"] }) },
        }),
      ),
    ),
    toggleRow("Allow models other than the primary", pool.allowMixed, change({ allowMixed: !pool.allowMixed })),
    toggleRow(
      "Clean up finished workers automatically",
      pool.autoCleanup,
      change({ autoCleanup: !pool.autoCleanup }),
    ),
    h.view.style({ gap: 4 }).children(
      h.text.style({ color: colors.ink, fontSize: 15, fontWeight: "700" }).children("Worker models"),
      h.text
        .style({ color: colors.muted, fontSize: 12 })
        .children("Capacity limits how many workers can use each model at once."),
      h.text.style({ color: colors.accent, fontSize: 13, fontWeight: "600" }).children(availability(pool, primary)),
    ),
    ...pool.entries.map((entry) => {
      const patch = (fields: Partial<PoolEntry>) =>
        change({ entries: pool.entries.map((e) => (e.id === entry.id ? { ...e, ...fields } : e)) })
      return h.view
        .key(entry.id)
        .style({
          borderRadius: 14,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface,
          padding: 12,
          gap: 10,
        })
        .children(
          h.view.style({ ...rowStyle, justifyContent: "space-between", gap: 8 }).children(
            h.view.style({ ...rowStyle, gap: 10 }).children(
              Switch(h, {
                props: {
                  checked: entry.enabled,
                  disabled,
                  trackColor: { false: colors.border, true: colors.accent },
                },
                onToggle: () => patch({ enabled: !entry.enabled }),
              }),
              h.text.style({ color: colors.ink, fontSize: 15, fontWeight: "700" }).children(providers[entry.kind]),
            ),
            ActionButton(h, {
              label: "Remove",
              variant: "danger",
              compact: true,
              disabled,
              onPress: change({ entries: pool.entries.filter((e) => e.id !== entry.id) }),
            }),
          ),
          entry.enabled && !eligible(pool, entry, primary)
            ? h.text
                .style({ color: colors.amber, fontSize: 12 })
                .children("Unavailable until you allow other models.")
            : null,
          needsPrivateTree(entry.kind)
            ? h.text
                .style({ color: colors.muted, fontSize: 12 })
                .children("Uses a private Git worktree. Reviews see committed files only.")
            : null,
          ModelPicker(h, {
            key: `entry-mp-${entry.id}`,
            props: { name: `${entry.id}-model`, kind: entry.kind, catalog, value: entry.model, disabled },
            onEmit: { Changed: ({ value: model }) => patch({ model }) },
          }),
          SelectPicker(h, {
            key: `entry-cap-${entry.id}`,
            props: {
              label: "Capacity",
              title: `${providers[entry.kind]} capacity`,
              value: String(entry.capacity),
              disabled,
              options: limits,
            },
            onEmit: { Selected: ({ value }) => patch({ capacity: Number(value) }) },
          }),
        )
    }),
    h.view.style({ flexDirection: "row", flexWrap: "wrap", gap: 8 }).children(
      ...(Object.keys(providers) as Array<PoolEntry["kind"]>).map((kind) =>
        ActionButton(h, {
          key: kind,
          label: `+ Add ${providers[kind]}${kind === "agy" ? " (Neon)" : ""}`,
          variant: "secondary",
          compact: true,
          disabled,
          onPress: add(kind),
        }),
      ),
    ),
  )
}
