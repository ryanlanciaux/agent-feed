import type { Html } from "@effect/ui/html";
import type { AgentKind, ModelsCatalog } from "../shared/agents.ts";

export const ModelPicker = <M>(h: Html.H<M>, opts: {
  name: string;
  value: string;
  kind: AgentKind;
  catalog: ModelsCatalog;
  onChange: (value: string) => M;
}) => {
  const { name, value, kind, catalog, onChange } = opts;
  const options = catalog[kind];
  const known = options.some(option => option.id === value);
  const source = catalog.sources?.[kind];
  const input = "w-full min-w-0 rounded-xl border border-border bg-black px-3 py-2 text-sm focus:border-accent";
  return h.div.class("min-w-0 space-y-1.5").children(
    h.label.class("block space-y-1").children(
      h.span.class("text-[13px] font-semibold text-muted-foreground").children("Model"),
      h.select.class(input).attr("name", name).prop("value", value)
        .on("change", ({ value }) => onChange(value))
        .children(
          !known && h.option.key("__saved__").attr("value", value).prop("selected", true).children(value || "Choose a model"),
          options.map(m => h.option.key(m.id || "__default__").attr("value", m.id).prop("selected", value === m.id)
            .children(m.label)),
        )),
    h.p.class("text-xs text-muted-foreground").children(source ?? "Checking installed models…"),
    kind === "grok" && catalog.grokLoginRequired && h.p.class("text-xs text-amber-400").children("Sign in on the host with grok login."),
    !known && !!value && source && h.p.class("text-xs text-amber-400").children("Unlisted ID · check your host’s model guard."),
    h.details.class("text-xs").children(
      h.summary.class("cursor-pointer font-semibold text-accent").children("Custom model ID"),
      h.input.class(input + " mt-2 font-mono").attrs({ name: name + "Custom", "aria-label": "Custom model ID", placeholder: "Exact model ID", maxlength: "100", autocomplete: "off", spellcheck: "false" })
        .prop("value", value).on("input", ({ value }) => onChange(value)),
      h.p.class("mt-1 wrap-anywhere text-muted-foreground").children("To allow an unlisted model, add ", h.code.children(`FEED_EXTRA_MODELS=${kind}:model-id`), " to .env and restart. External guard rules still apply."),
    ),
  );
};
