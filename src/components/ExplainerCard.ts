import { Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";

import { MarkWalkthroughSeen } from "../queries/Walkthroughs.ts";
import { Explainer, type ExplainerKind, type ExplainerStepStatus } from "../shared/explainer.ts";

const ExplainerMessage = UiSchema.TaggedEnum({
  ToggledExpanded: {},
  FullScreen: { open: Schema.Boolean },
  SelectedStep: { index: Schema.Number },
});

const kindBadge: Record<ExplainerKind, { label: string; cls: string }> = {
  architecture: { label: "Architecture", cls: "bg-[#7856ff]/20 text-[#b79eff]" },
  walkthrough: { label: "Walkthrough", cls: "bg-[#1d9bf0]/20 text-[#7bc8ff]" },
  diff: { label: "Diff", cls: "bg-[#00ba7c]/20 text-[#66e6b8]" },
  investigation: { label: "Investigation", cls: "bg-[#ff7a00]/20 text-[#ffb76b]" },
  plan: { label: "Plan", cls: "bg-[#f91880]/20 text-[#ff82ba]" },
};

const stepStatusDot: Record<ExplainerStepStatus, string> = {
  done: "bg-[#00ba7c]",
  changed: "bg-[#ff7a00]",
  added: "bg-[#1d9bf0]",
  note: "bg-muted-foreground",
};

const Card = Html.component({
  name: "ExplainerCard",
  props: Schema.Struct({
    explainer: Explainer,
    embedded: Schema.optionalKey(Schema.Boolean),
    defaultExpanded: Schema.optionalKey(Schema.Boolean),
  }),
  model: Schema.Struct({
    expanded: Schema.Boolean,
    full: Schema.Boolean,
    activeStep: Schema.Number,
  }),
  message: ExplainerMessage,
}).make({
  init: $ => {
    const model = { expanded: $.props.defaultExpanded === true, activeStep: 0, full: false };
    const item = $.props.explainer;
    return !$.props.embedded && model.expanded && item.kind === "walkthrough" && item.steps?.[0]?.svg
      ? $.set(model).run(MarkWalkthroughSeen.make({ id: item.id })) : model;
  },
  update: {
    FullScreen: ($, { open }) => $.evolve({ full: open }),
    ToggledExpanded: $ => {
      const item = $.props.explainer;
      const next = $.evolve({ expanded: !$.model.expanded });
      return !$.props.embedded && !$.model.expanded && item.kind === "walkthrough" && item.steps?.[0]?.svg
        ? next.run(MarkWalkthroughSeen.make({ id: item.id })) : next;
    },
    SelectedStep: ($, { index }) => $.evolve({ activeStep: index, expanded: true }),
  },
  view: (h, model) => {
    const exp = h.props.explainer;
    const badge = kindBadge[exp.kind];
    const stats = exp.stats;
    const steps = exp.steps ?? [];
    const current = steps[model.activeStep];
    const overview = steps.filter(step => step.svg && step.status !== "note").at(-1);
    const player = (full: boolean) => current?.svg && h.div.class("space-y-2").children(
      h.div.class("flex items-center justify-between text-[13px] font-semibold").children(
        h.span.class("text-muted-foreground").children(`Step ${model.activeStep + 1} of ${steps.length}`),
        h.button.class("rounded-full px-3 py-2 text-accent hover:bg-hover").attr("type", "button")
          .on("click", ExplainerMessage.FullScreen({ open: !full })).children(full ? "Close" : "Enlarge")),
      h.div.class("flex gap-1").children(steps.map((s, i) =>
        h.button.key(String(i)).class("flex-1 py-2")
          .attrs({ type: "button", "aria-label": `Step ${i + 1}: ${s.title}`, "aria-current": model.activeStep === i ? "step" : "false" })
          .on("click", ExplainerMessage.SelectedStep({ index: i }))
          .children(h.span.class("block h-1 rounded-full", model.activeStep >= i ? "bg-accent" : "bg-border")))),
      // Keep generated SVG isolated as an image, including when enlarged.
      h.div.class("overflow-auto rounded-xl bg-[#101215]", full && "max-h-[58dvh]").children(
        h.img.class("mx-auto block", full ? "w-full min-w-[640px] max-w-none" : "max-h-80 w-full")
          .attrs({ src: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(current.svg), alt: current.title })),
      h.div.attr("aria-live", "polite").children(
        h.h5.class("font-bold").children(current.title),
        h.p.class("mt-1 text-sm text-muted-foreground").children(current.detail)),
      h.div.class("flex justify-between pt-2 text-sm font-bold").children(
        [-1, 1].map(delta => {
          const index = model.activeStep + delta;
          return h.button.key(String(delta)).class("rounded-full border border-border px-4 py-2 hover:bg-hover disabled:opacity-40")
            .attr("type", "button").disabled(!steps[index])
            .on("click", ExplainerMessage.SelectedStep({ index })).children(delta < 0 ? "← Previous" : "Next →");
        })),
    );
    const hasDetails = steps.length > 0 || exp.sections.length > 0 || Boolean(exp.diagram);

    return h.section
      .class("pointer-events-auto relative z-10 mt-2 overflow-hidden rounded-2xl border border-border bg-[#16181c]/80")
      .attr("data-explainer-id", exp.id)
      .children(
        h.div.class("px-3.5 py-3").children(
          h.div.class("flex flex-wrap items-center gap-2").children(
            h.span.class("rounded-full px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide", badge.cls).children(badge.label),
            stats?.filesChanged !== undefined &&
              h.span.class("font-mono text-[12px] text-muted-foreground").children(`${stats.filesChanged} files`),
            stats?.additions !== undefined &&
              h.span.class("font-mono text-[12px] text-[#00ba7c]").children(`+${stats.additions}`),
            stats?.deletions !== undefined &&
              h.span.class("font-mono text-[12px] text-[#f4212e]").children(`-${stats.deletions}`),
            stats?.testsPassed &&
              h.span.class("rounded-full bg-[#00ba7c]/15 px-2 py-0.5 font-mono text-[11px] text-[#66e6b8]").children(stats.testsPassed),
          ),
          h.h4.class("mt-1.5 text-[15px] font-bold text-foreground").children(exp.title),
          h.p.class("mt-1 text-[14px] leading-5 text-muted-foreground whitespace-pre-wrap").children(exp.summary),
          !model.expanded && overview?.svg && h.button.class("mt-2 block w-full cursor-zoom-in rounded-lg bg-[#101215]")
            .attrs({ type: "button", "aria-label": "Open diagram" })
            .on("click", ExplainerMessage.ToggledExpanded())
            .children(h.img.class("max-h-72 w-full object-contain").attrs({
              src: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(overview.svg), alt: overview.title, loading: "lazy",
            })),
          hasDetails &&
            h.button
              .class("mt-2.5 inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1 text-[12px] font-semibold text-accent transition-colors hover:bg-white/10")
              .attrs({ type: "button", "aria-expanded": model.expanded ? "true" : "false" })
              .on("click", ExplainerMessage.ToggledExpanded())
              .children(
                model.expanded
                  ? current?.svg ? "Hide walkthrough" : "Hide explainer"
                  : current?.svg ? `View walkthrough · ${steps.length} steps`
                  : `Inspect explainer${steps.length ? ` · ${steps.length} steps` : ""}${exp.sections.length ? ` · ${exp.sections.length} sections` : ""}`,
              ),
        ),
        model.expanded &&
          hasDetails &&
          h.div.class("space-y-3 border-t border-border bg-black/40 px-3.5 py-3").children(
            exp.diagram &&
              h.pre
                .class("overflow-x-auto rounded-xl border border-border bg-black/70 p-3 font-mono text-[12px] leading-5 text-foreground")
                .children(exp.diagram),
            current?.svg && player(false),
            current?.svg && h.dialog.class("m-auto w-[min(96vw,1100px)] rounded-xl bg-[#16181c] p-4 text-foreground backdrop:bg-black/80")
              .attr("aria-label", exp.title).modal(model.full)
              .on("cancel", ExplainerMessage.FullScreen({ open: false }))
              .on("close", ExplainerMessage.FullScreen({ open: false }))
              .on("keydown", ({ key }) => {
                const index = model.activeStep + (key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0);
                return index !== model.activeStep && steps[index] ? ExplainerMessage.SelectedStep({ index }) : undefined;
              }, { preventDefault: true })
              .children(model.full && player(true)),
            !current?.svg && steps.length > 0 &&
              h.div.class("space-y-2").children(
                h.div.class("flex flex-wrap gap-1.5").children(
                  steps.map((step, i) =>
                    h.button
                      .key(String(i))
                      .class(
                        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] font-semibold transition-colors",
                        model.activeStep === i
                          ? "border-accent bg-accent/15 text-foreground"
                          : "border-border text-muted-foreground hover:bg-white/10",
                      )
                      .attrs({ type: "button" })
                      .on("click", ExplainerMessage.SelectedStep({ index: i }))
                      .children(
                        h.span.class("inline-block size-2 rounded-full", stepStatusDot[step.status ?? "note"]),
                        `${i + 1}. ${step.title}`,
                      ),
                  ),
                ),
                steps[model.activeStep] &&
                  h.div.class("rounded-xl border border-border bg-[#16181c]/70 p-3").children(
                    h.div.class("text-[13px] font-bold text-foreground").children(steps[model.activeStep]!.title),
                    h.p.class("mt-1 whitespace-pre-wrap text-[13px] leading-5 text-muted-foreground").children(steps[model.activeStep]!.detail),
                  ),
              ),
            exp.sections.map((section, idx) =>
              h.div.key(String(idx)).class("space-y-1.5 rounded-xl border border-border/80 bg-[#16181c]/40 p-3").children(
                h.h5.class("text-[13px] font-bold text-foreground").children(section.heading),
                section.body && h.p.class("whitespace-pre-wrap text-[13px] leading-5 text-muted-foreground").children(section.body),
                section.files &&
                  section.files.length > 0 &&
                  h.div.class("flex flex-wrap gap-1 pt-0.5").children(
                    section.files.map((f) =>
                      h.span.key(f).class("rounded-md bg-white/10 px-1.5 py-0.5 font-mono text-[11px] text-foreground/90").children(f),
                    ),
                  ),
                section.code &&
                  h.pre
                    .class("mt-1.5 overflow-x-auto rounded-lg border border-border bg-black/80 p-2.5 font-mono text-[12px] leading-5 text-foreground")
                    .children(section.code),
              ),
            ),
          ),
      );
  },
});

export const ExplainerCard = Card.pipe(Component.provide(MarkWalkthroughSeen.layer));
