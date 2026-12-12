import { ModelPicker } from "./ModelPicker.ts";
import { needsPrivateTree } from "../shared/agents.ts";
import type { Html } from "@effect/ui/html";
import type { DispatcherConfig, ModelsCatalog, PoolConfig, PoolEntry } from "../shared/agents.ts";

const modes = {
  solo: "Solo · Primary only",
  auto: "Auto · Delegate when useful",
  prefer: "Prefer workers",
  max: "Max · Parallelize where possible",
};
const reviews = { auto: "As needed", always: "Always", off: "Off" };
const providers = { codex: "Codex", claude: "Claude", agy: "agy", grok: "Grok" };
const limits = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [i + 1, String(i + 1)]));
const muted = "text-[13px] text-muted-foreground";
const button = "rounded-full border border-border px-3 py-1.5 text-sm font-semibold hover:bg-white/10";

const eligible = (pool: PoolConfig, entry: PoolEntry, primary: DispatcherConfig) =>
  pool.allowMixed || (entry.kind === primary.kind && entry.model === primary.model);

const availability = (pool: PoolConfig, primary: DispatcherConfig) => {
  if (pool.mode === "solo") return "Workers paused in Solo mode";
  const slots = pool.entries.reduce((sum, entry) => sum + (entry.enabled && eligible(pool, entry, primary) ? entry.capacity : 0), 0);
  const count = Math.min(pool.maxWorkers, slots);
  return count ? `Up to ${count} parallel worker${count === 1 ? "" : "s"}` : "Add or enable a model to use workers";
};

export const PoolSummary = <Msg>(h: Html.H<Msg>, pool: PoolConfig, primary: DispatcherConfig, edit: Msg) =>
  h.section.class("flex items-center justify-between gap-3 border-b border-border px-4 py-4").children(
    h.div.class("min-w-0 space-y-1").children(
      h.h2.class("font-bold").children("Execution pool"),
      h.p.class("text-sm").children(modes[pool.mode]),
      h.p.class(muted).children(availability(pool, primary), " · Review ", reviews[pool.review].toLowerCase()),
      pool.mode !== "solo" && pool.entries.filter(e => e.enabled && eligible(pool, e, primary)).map(e =>
        h.p.key(e.id).class("truncate text-sm").children(`${providers[e.kind]} · ${e.model || "CLI default"} × ${e.capacity}`),
      ),
    ),
    h.button.class(button).attrs({ type: "button", "aria-label": "Edit execution pool" }).on("click", edit).children("Edit"),
  );

export const PoolSettings = <Msg>(
  h: Html.H<Msg>,
  pool: PoolConfig,
  primary: DispatcherConfig,
  catalog: ModelsCatalog,
  onChange: (pool: PoolConfig) => Msg,
) => {
  const change = (patch: Partial<PoolConfig>) => onChange({ ...pool, ...patch });
  const select = <T extends string>(label: string, value: T, options: Record<T, string>, update: (next: T) => Msg) =>
    h.label.class("block min-w-0 space-y-1").children(
      h.span.class(muted, "font-semibold").children(label),
      h.select.class("w-full rounded-xl border border-border bg-black px-3 py-2 text-sm focus:border-accent")
        .prop("value", value)
        .on("change", ({ value }) => update(value as T))
        .children((Object.keys(options) as T[]).map(key =>
          h.option.key(key || "__default__").attr("value", key).prop("selected", key === value).children(options[key]),
        )),
    );
  const toggle = (label: string, enabled: boolean, message: Msg) =>
    h.button.class("flex items-center justify-between gap-3 rounded-xl border border-border px-3 py-2 text-left text-sm")
      .attrs({ type: "button", "aria-pressed": enabled ? "true" : "false" })
      .on("click", message)
      .children(label, h.span.class(enabled ? "text-accent" : "text-muted-foreground").children(enabled ? "On" : "Off"));
  const add = (kind: PoolEntry["kind"]) => {
    let n = 1;
    while (pool.entries.some(e => e.id === `${kind}-${n}`)) n++;
    const preferred = { claude: "sonnet", agy: "gemini-4-neon-high", grok: "grok-4.7", codex: "" }[kind];
    const model = catalog[kind].find(m => m.id === preferred)?.id ?? catalog[kind].find(m => m.id)?.id ?? "";
    const entry = { id: `${kind}-${n}`, kind, model, capacity: 1, enabled: true };
    return change({ entries: [...pool.entries, entry] });
  };

  return h.section.class("space-y-4").children(
    h.h2.class("text-lg font-bold").children("Execution pool"),
    select("Delegation", pool.mode, modes, mode => change({ mode })),
    h.div.class("grid grid-cols-2 gap-3").children(
      select("Max workers", String(pool.maxWorkers), limits, value => change({ maxWorkers: Number(value) })),
      select("Review", pool.review, reviews, review => change({ review })),
    ),
    h.div.class("grid gap-2").children(
      toggle("Allow models other than the primary", pool.allowMixed, change({ allowMixed: !pool.allowMixed })),
      toggle("Clean up finished workers automatically", pool.autoCleanup, change({ autoCleanup: !pool.autoCleanup })),
    ),
    h.div.children(
      h.h3.class("font-semibold").children("Worker models"),
      h.p.class(muted).children("Capacity limits how many workers can use each model at once."),
      h.p.class("mt-1 text-sm text-accent").attr("aria-live", "polite").children(availability(pool, primary)),
    ),
    pool.entries.map(entry => {
      const patch = (fields: Partial<PoolEntry>) =>
        change({ entries: pool.entries.map(e => e.id === entry.id ? { ...e, ...fields } : e) });
      return h.div.key(entry.id).class("space-y-3 rounded-2xl border border-border p-3").attrs({ role: "group", "aria-label": entry.id }).children(
        h.div.class("flex flex-wrap items-center justify-between gap-2").children(
          toggle(providers[entry.kind], entry.enabled, patch({ enabled: !entry.enabled })),
          h.button.class("px-2 py-1 text-sm text-[#f4212e]").attr("type", "button")
            .on("click", change({ entries: pool.entries.filter(e => e.id !== entry.id) })).children("Remove"),
        ),
        entry.enabled && !eligible(pool, entry, primary) && h.p.class("text-sm text-amber-400").children("Unavailable until you allow other models."),
        needsPrivateTree(entry.kind) && h.p.class(muted).children("Uses a private Git worktree. Reviews see committed files only."),
        h.div.class("grid grid-cols-[minmax(0,1fr)_6rem] gap-3").children(
          ModelPicker(h, { name: entry.id + "-model", kind: entry.kind, catalog, value: entry.model, onChange: model => patch({ model }) }),
          select("Capacity", String(entry.capacity), limits, value => patch({ capacity: Number(value) })),
        ),
      );
    }),
    h.div.class("flex flex-wrap gap-2").children(
      (Object.keys(providers) as PoolEntry["kind"][]).map(kind =>
        h.button.key(kind).class(button).attr("type", "button").on("click", add(kind))
          .children("+ Add " + providers[kind] + (kind === "agy" ? " (Neon)" : ""))),
    ),
  );
};
