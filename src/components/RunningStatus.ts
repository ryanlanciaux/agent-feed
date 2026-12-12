import { GetPool } from "../queries/Pool.ts";
import { workerLabel } from "./Activity.ts";
import { needsMe } from "../shared/activity.ts";
import { UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import { controlLabel } from "../shared/controls.ts";
import { GetFeed } from "../queries/GetFeed.ts";
import { postHref } from "../routes.ts";

const Message = UiSchema.TaggedEnum({ Toggle: {}, Close: {} });

export const RunningStatus = Html.component({
  name: "RunningStatus",
  model: Schema.Struct({ open: Schema.Boolean }),
  message: Message,
  queries: { pool: { query: GetPool, args: () => ({}) }, feed: { query: GetFeed, args: () => ({}) } },
}).make({
  init: () => ({ open: false }),
  update: {
    Toggle: $ => $.evolve({ open: !$.model.open }),
    Close: $ => $.evolve({ open: false }),
  },
  view: (h, model) => AsyncResult.match(h.queries.feed, {
    onInitial: () => h.span.class("text-xs text-muted-foreground").children("Checking…"),
    onFailure: () => h.span.class("text-xs text-amber-400").children("Status unavailable"),
    onSuccess: ({ value }) => {
      const tasks = value.filter(({ activity: a }) => a.running ?? a.status === "Working");
      const pending = value.filter(row => needsMe(row.activity));
      const busy = tasks.length > 0;
      const mode = AsyncResult.isSuccess(h.queries.pool) && h.queries.pool.value.dispatcher;
      const idle = mode === "offline" ? "Offline" : mode === "connecting" ? "Connecting…" : "Idle";
      return h.div.class("shrink-0")
        .on("keydown", ({ key }) => key === "Escape" ? Message.Close() : undefined)
        .children(
          h.button.class("relative z-10 flex items-center gap-2 rounded-full px-3 py-2 text-sm font-semibold tabular-nums transition-colors",
            pending.length ? "bg-amber-400/10 text-amber-300 hover:bg-amber-400/20" : busy ? "bg-emerald-400/10 text-emerald-400 hover:bg-emerald-400/20" : "text-muted-foreground hover:bg-hover")
            .attrs({ type: "button", "aria-expanded": model.open ? "true" : "false" })
            .on("click", Message.Toggle()).children(
              h.span.class("size-2 rounded-full bg-current", busy && "motion-safe:animate-pulse"),
              h.span.attr("aria-live", "polite").children(pending.length ? `${pending.length} waiting${busy ? " · " + tasks.length + " running" : ""}` : busy ? `${tasks.length} running` : idle),
              h.span.class("mb-1 size-1.5 rotate-45 border-r border-b", model.open && "mt-1 mb-0 rotate-225")),
          model.open && h.div(
            h.button.class("absolute inset-x-0 top-full h-screen cursor-default")
              .attrs({ type: "button", "aria-label": "Close running tasks", tabindex: "-1" }).on("click", Message.Close()),
            h.section.class("absolute top-full right-2 z-10 max-h-[65dvh] w-[min(25rem,calc(100%-1rem))] divide-y divide-border overflow-y-auto rounded-2xl border border-border bg-black shadow-2xl")
              .attr("aria-label", "Running tasks").children(
                pending.map(({ post, activity: a }) => h.a.key("pending-" + post.id)
                  .class("block p-3 text-sm hover:bg-hover").attr("href", postHref(a.preview?.id ?? post.id))
                  .on("click", Message.Close()).children(
                    h.span.class("font-bold text-amber-300").children(a.status === "Failed" ? "Review failure" : "Answer @" + (a.preview?.handle ?? "agent")),
                    h.p.class("mt-1 line-clamp-2 wrap-anywhere").children(a.preview?.body ?? post.body))),
                !pending.length && !busy && h.p.class("p-4 text-sm text-muted-foreground").children(mode === "offline" ? "Dispatcher offline. Run pnpm dispatcher on the host." : "No tasks running right now."),
                tasks.map(({ post, activity: a }) => {
                  const workers = a.workers.filter(w => w.status === "running");
                  const steps = a.steps.filter(s => s.status === "running");
                  const request = a.request || post.body;
                  return h.a.key(post.id).class("block space-y-1 px-4 py-3 hover:bg-hover focus:bg-hover")
                    .attr("href", postHref(post.id)).on("click", Message.Close()).children(
                      h.div.class("flex items-center gap-2 text-sm font-bold text-emerald-400").children(
                        a.owner ? `@${a.owner}` : "Running",
                        h.span.class("ml-auto text-xs font-medium text-accent").children("Open thread →")),
                      h.p.class("line-clamp-2 text-[15px] leading-5 wrap-anywhere").children(controlLabel(request)),
                      a.minutesLeft !== undefined ? h.span.class("text-xs text-amber-400").children(
        a.minutesLeft ? `Primary time limit in ${a.minutesLeft} min` : "Primary is finishing up") : a.stalled && h.p.class("text-xs text-amber-400").children("No update for 15+ min"),
                      a.preview && a.preview.body !== request && h.p.class("line-clamp-2 text-sm text-muted-foreground wrap-anywhere").children(a.preview.body),
                      steps.length > 0 && h.p.class("text-xs text-muted-foreground").children(steps.map(s => `Step ${s.index} · @${s.handle}`).join(" / ")),
                      workers.map(w => h.div.key(w.id).class("mt-2 border-l border-emerald-400/50 pl-2 text-xs wrap-anywhere").children(
                        h.p.class("text-muted-foreground").children(workerLabel(w)),
                        w.assignment && h.p.class("line-clamp-2").children(w.assignment))));
                }))),
        );
    },
  }),
});
