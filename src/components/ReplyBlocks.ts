import { UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import type { Post } from "../domain/Feed.ts";
import type { ReplyBlock } from "../shared/blocks.ts";
import { ExplainerSection } from "../shared/explainer.ts";
import { TodoCard } from "./TodoCard.ts";
import { PostBody } from "./PostMarkdown.ts";
import { MediaGallery } from "./MediaGallery.ts";
import { ExplainerCard } from "./ExplainerCard.ts";

const Navigate = UiSchema.TaggedEnum({ Select: { index: Schema.Number } });
const DiffCard = Html.component({
  name: "AnnotatedDiff", props: Schema.Struct({ sections: Schema.Array(ExplainerSection) }),
  model: Schema.Struct({ index: Schema.Number }), message: Navigate,
}).make({
  init: () => ({ index: 0 }),
  update: { Select: ($, { index }) => $.evolve({ index }) },
  view: (h, { index }) => {
    const { sections } = h.props;
    const current = sections[index] ?? sections[0];
    if (!current) return h.div();
    const button = "rounded-full border border-border px-3 py-1 text-xs font-semibold hover:bg-hover disabled:opacity-30";
    return h.section.class("pointer-events-auto mt-3 overflow-hidden rounded-2xl border border-border").attr("aria-label", "Annotated diff").children(
      h.div.class("flex flex-wrap items-center gap-2 bg-white/5 px-3 py-2").children(
        h.span.class("mr-auto text-xs font-bold").children("Annotated diff"),
        sections.length > 1 && h.button.class(button).attr("type","button").disabled(!index)
          .on("click", Navigate.Select({ index: index - 1 })).children("Previous"),
        h.span.class("text-xs text-muted-foreground tabular-nums").children(`${index + 1} / ${sections.length}`),
        sections.length > 1 && h.button.class(button).attr("type","button").disabled(!sections[index + 1])
          .on("click", Navigate.Select({ index: index + 1 })).children("Next")),
      h.div.class("space-y-1 p-3 text-sm wrap-anywhere").attr("aria-live","polite").children(
        h.h4.class("font-bold").children(current.heading),
        !!current.files?.length && h.p.class("font-mono text-xs text-muted-foreground").children(current.files.join(", ")),
        h.p.children(current.body)),
      current.code && h.pre.class("max-h-80 overflow-auto border-t border-border text-xs leading-5").children(
        h.code.class("block min-w-max").children(current.code.split("\n").map((line, i) =>
          h.span.key(String(i)).class("block min-h-5 px-3",
            line.startsWith("+") ? "bg-emerald-500/15 text-emerald-300" :
            line.startsWith("-") ? "bg-rose-500/15 text-rose-300" :
            line.startsWith("@@") ? "bg-sky-500/10 text-sky-300" : "text-foreground").children(line)))),
    );
  },
});

type Source = Pick<Post, "id" | "media" | "blocks">;
type Content = ReplyBlock | { type: "explainer"; value: NonNullable<Post["explainer"]> };

// Legacy posts keep their wire format and use the same renderers as ordered replies.
export function ReplyBlocks<M>(h: Html.H<M>, post: Source, defaults: Content[], focus = false) {
  const blocks: Content[] = post.blocks ? [...post.blocks] : defaults;
  if (!post.blocks && post.media?.length) blocks.push({ type: "gallery" });
  return blocks.map((block, i) => {
    const key = post.id + "-" + i;
    switch (block.type) {
      case "markdown": return PostBody(h, block.text, focus ? "mt-1 text-[17px] leading-6" : "mt-0.5 text-[15px] leading-5");
      case "todo": return TodoCard(h, { key, props: { id: block.id } });
      case "gallery": return MediaGallery(h, post);
      case "diff": return DiffCard(h, { key, props: { sections: block.sections } });
      case "diagram": return ExplainerCard(h, { key, props: {
        explainer: { ...block, kind: "walkthrough", id: key, postId: post.id, sections: [], createdAt: "" },
        defaultExpanded: focus, embedded: true,
      } });
      case "explainer": return ExplainerCard(h, { key, props: { explainer: block.value, defaultExpanded: focus } });
    }
  });
}

export function PostContent<M>(h: Html.H<M>, post: Post, body: string, focus: boolean) {
  const blocks: Content[] = [];
  const exp = post.explainer;
  if (!exp?.steps?.[0]?.svg || body !== `Walkthrough · ${exp.title}`) blocks.push({ type: "markdown", text: body });
  if (exp) {
    const diff = exp.sections.filter(s => s.language === "diff");
    if (diff.length) blocks.push({ type: "diff", sections: diff });
    const sections = exp.sections.filter(s => s.language !== "diff");
    if (exp.kind !== "diff" || !diff.length || sections.length) blocks.push({ type: "explainer", value: { ...exp, sections } });
  }
  return ReplyBlocks(h, post, blocks, focus);
}
