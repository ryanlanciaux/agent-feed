import { WorkerActions } from "./WorkerActions.ts";
import { ReplyBlocks } from "./ReplyBlocks.ts";
import { controlLabel } from "../shared/controls.ts";
import type { Html } from "@effect/ui/html";
import { relativeTime } from "../domain/Feed.ts";
import { postHref } from "../routes.ts";
import { needsMe, type Activity } from "../shared/activity.ts";

const tone = (a: Activity) => needsMe(a) ? "text-amber-400" : a.status === "Working" ? "text-emerald-400" :
  a.status === "Completed" ? "text-accent" : "text-muted-foreground";

type Worker = Activity["workers"][number];

export const workerLabel = (w: Worker) =>
  [...new Set([w.lane, w.entry, w.kind, w.model].filter(Boolean)), `@${w.owner}`].join(" · ");

const WorkerRow = <M>(h: Html.H<M>, w: Worker) =>
  h.li.key(w.id).class("space-y-1 wrap-anywhere").children(
    h.div.class("flex items-baseline justify-between gap-2").children(
      h.span.class("font-semibold").children(workerLabel(w)),
      h.span.class(w.status === "running" ? "text-emerald-400" : w.status === "done" ? "text-muted-foreground" : "text-amber-400").children(w.status)),
    w.assignment && h.p.class("whitespace-pre-wrap").children(w.assignment),
    w.status === "running" && WorkerActions(h, { key: w.id, props: { id: w.id, lane: w.lane, owner: w.owner } }));

export const ActivitySummary = <M>(h: Html.H<M>, a: Activity, now: number, preview = true) => {
  const live = a.workers.filter(w => w.status === "running");
  const history = a.workers.filter(w => w.status !== "running");
  return h.div.class("pointer-events-auto mt-2 text-[13px]").children(
    h.div.class("flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground").children(
      h.span.class("font-bold", tone(a)).children(a.status),
      a.minutesLeft !== undefined ? h.span.class("text-xs text-amber-400").children(
        a.minutesLeft ? `Primary time limit in ${a.minutesLeft} min` : "Primary is finishing up") : a.stalled && h.span.class("text-amber-400").children("No update for 15+ min"),
      a.owner && h.span.children(`@${a.owner}`),
      a.count > 0 && h.span.children(`· ${a.count} update${a.count === 1 ? "" : "s"} · ${relativeTime(a.updatedAt, now)}`)),
    live.length > 0 && h.ul.class("mt-2 divide-y divide-border rounded-xl border border-border px-3 pt-2 [&>li+li]:pt-2")
      .attr("aria-label", "Working now").children(live.map(w => WorkerRow(h, w))),
    (history.length > 0 || a.steps.length > 0) && h.details.class("mt-1").children(
      h.summary.class("cursor-pointer font-semibold text-accent").children([
        history.length && `${history.length} past worker${history.length === 1 ? "" : "s"}`,
        a.steps.length && `${a.steps.filter(s => s.status === "done").length}/${a.steps.length} steps complete`,
      ].filter(Boolean).join(" · ")),
      h.ul.class("my-2 space-y-1 border-l border-border pl-3").children(
        a.steps.map(s => h.li.key(String(s.index)).children(`${s.index}. @${s.handle} · ${s.status}`)),
        history.map(w => WorkerRow(h, w)))),
    preview && a.preview && h.a.class("mt-2 block rounded-xl border border-border px-3 py-2 hover:bg-hover")
      .attr("href", postHref(a.preview.id)).children(
        h.span.class("font-bold").children(`@${a.preview.handle}`),
        (!a.preview.blocks || !!a.preview.diagramSvg) && h.span.class("mt-0.5 text-[14px] leading-5 wrap-anywhere", needsMe(a) ? "block whitespace-pre-wrap" : "line-clamp-3").children(a.completion?.outcome ?? controlLabel(a.preview.body)),
        a.completion && (a.completion.files !== null || a.completion.checks) && h.span.class("mt-1 block text-muted-foreground wrap-anywhere").children(
          [a.completion.files !== null ? `${a.completion.files} files changed` : "", a.completion.checks && "Checks · " + a.completion.checks].filter(Boolean).join(" · ")),
        a.completion?.review && h.span.class("mt-1 block text-amber-400 wrap-anywhere").children("Review · ", a.completion.review),
        a.preview.diagramSvg && h.img.class("mt-2 max-h-72 w-full rounded-lg bg-[#101215] object-contain")
          .attrs({ src: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(a.preview.diagramSvg), alt: a.preview.body, loading: "lazy" }),
        a.preview.body.startsWith("Walkthrough · ") && h.span.class("mt-1 block font-semibold text-accent").children("View walkthrough →"),
        needsMe(a) && h.span.class("mt-1 block font-semibold text-accent").children(a.status === "Failed" ? "Review failure →" : "Answer →")),
    preview && a.preview && ReplyBlocks(h, a.preview, []),
  );
};
