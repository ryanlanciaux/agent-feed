import { UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { Media } from "../shared/media.ts";
import { ReferenceChip } from "./ReelMedia.ts";

const Message = UiSchema.TaggedEnum({
  Open: { index: Schema.Number },
  Close: {},
  Zoom: {},
  StartSwipe: { x: Schema.Number, y: Schema.Number },
  EndSwipe: { x: Schema.Number, y: Schema.Number },
});

// object-contain leaves bands inside the element that look like the backdrop.
function onBackdrop(x: number, y: number) {
  const target = document.elementFromPoint(x, y);
  if (!(target instanceof HTMLImageElement || target instanceof HTMLVideoElement)) return true;
  const box = target.getBoundingClientRect();
  const video = target instanceof HTMLVideoElement;
  const width = video ? target.videoWidth : target.naturalWidth;
  const height = video ? target.videoHeight : target.naturalHeight;
  if (!width || !height || (video && y >= box.bottom - 64)) return false;
  const scale = Math.min(box.width / width, box.height / height);
  const insetX = (box.width - width * scale) / 2;
  const insetY = (box.height - height * scale) / 2;
  return x < box.left + insetX || x > box.right - insetX || y < box.top + insetY || y > box.bottom - insetY;
}

const Gallery = Html.component({
  name: "MediaGallery",
  props: Schema.Struct({ items: Schema.Array(Media), postId: Schema.String }),
  model: Schema.Struct({
    zoom: Schema.Boolean,
    index: Schema.NullOr(Schema.Number),
    start: Schema.NullOr(Schema.Struct({ x: Schema.Number, y: Schema.Number })),
  }),
  message: Message,
}).make({
  init: () => ({ index: null, start: null, zoom: false }),
  update: {
    Open: ($, { index }) => $.evolve({ index, start: null, zoom: false }),
    Close: $ => $.evolve({ index: null, start: null, zoom: false }),
    Zoom: $ => $.evolve({ zoom: !$.model.zoom, start: null }),
    StartSwipe: ($, { x, y }) => $.evolve({ start: { x, y } }),
    EndSwipe: ($, { x, y }) => {
      const { start, index } = $.model;
      if (!start || index === null) return $.model;
      const dx = start.x - x;
      const next = index + Math.sign(dx);
      return $.evolve({ start: null, index: Math.abs(dx) > Math.max(48, Math.abs(start.y - y)) && $.props.items[next] ? next : index });
    },
  },
  view: (h, { index, zoom }) => {
    const { items, postId } = h.props;
    const multiple = items.length > 1;
    const current = index === null ? undefined : items[index];
    const label = (item: Media, i: number) => item.caption || (item.kind === "image" ? "Image " : "Video ") + (i + 1);
    const control = "grid size-11 shrink-0 place-items-center rounded-full bg-white/10 text-2xl text-white hover:bg-white/20 disabled:opacity-30";
    return h.div.class("pointer-events-auto relative mt-2 min-w-0").children(
      h.div.class("flex snap-x snap-mandatory gap-2 overflow-x-auto overscroll-x-contain rounded-2xl [scrollbar-width:thin]")
        .attrs({ role: "group", "aria-label": "Attachments" }).children(
          items.map((item, i) => h.button.key(item.id)
            .class("relative min-w-0 shrink-0 snap-start cursor-zoom-in overflow-hidden rounded-2xl border border-border bg-[#101214] focus-visible:outline-offset-[-3px]",
              multiple ? "aspect-[4/3] w-[88%]" : "w-full")
            .attrs({ type: "button", "aria-label": "Open " + label(item, i) })
            .on("click", Message.Open({ index: i })).children(
              item.kind === "image"
                ? h.img.class("block w-full object-contain", multiple ? "h-full" : "max-h-[min(60dvh,540px)]")
                    .attrs({ src: item.url, alt: label(item, i), loading: "lazy" })
                : h.video.class("block w-full object-contain", multiple ? "h-full" : "max-h-[min(60dvh,540px)]")
                    .attrs({ src: item.url + "#t=0.001", preload: "metadata", playsinline: "true" }).prop("muted", true),
              item.kind !== "image" && h.span.class("absolute inset-0 grid place-items-center").attr("aria-hidden", "true").children(
                h.span.class("grid size-12 place-items-center rounded-full border border-white/40 bg-black/65 pl-1 text-xl text-white").children("▶")),
              multiple && h.span.class("absolute right-2 top-2 rounded-full bg-black/75 px-2 py-1 text-xs font-semibold text-white tabular-nums")
                .children(`${i + 1} / ${items.length}`),
            ))),
      items[0]?.kind === "reel" && h.div.class("mt-1").children(ReferenceChip(h, items[0], postId)),
      h.dialog.class("media-viewer m-auto h-[96dvh] w-[98vw] max-w-none max-h-none bg-transparent text-white backdrop:bg-black/95")
        .attr("aria-label", "Media viewer").modal(!!current)
        .on("click", ({ x, y }) => onBackdrop(x, y) ? Message.Close() : undefined)
        .on("close", Message.Close()).on("cancel", Message.Close())
        .on("keydown", ({ key }) => {
          if (index === null || (key !== "ArrowLeft" && key !== "ArrowRight")) return;
          const next = index + (key === "ArrowRight" ? 1 : -1);
          return items[next] ? Message.Open({ index: next }) : undefined;
        })
        .children(current && index !== null && h.div.class("flex h-full flex-col gap-2 px-2").children(
          h.div.class("flex items-center justify-between gap-2").children(
            h.span.class("truncate text-sm font-semibold").attr("aria-live", "polite").children(
              multiple ? `${index + 1} of ${items.length}` : label(current, index)),
            current.kind === "image" && h.button.class("ml-auto rounded-full bg-white/10 px-4 py-2 text-sm font-semibold hover:bg-white/20")
              .attr("type", "button").on("click", Message.Zoom()).children(zoom ? "Fit" : "Zoom in"),
            h.button.class(control).attrs({ type: "button", "aria-label": "Close viewer" }).on("click", Message.Close()).children("×")),
          h.div.class("min-h-0 flex-1", zoom ? "overflow-auto overscroll-contain" : "flex touch-pan-y items-center justify-center")
            .on("pointerdown", ({ x, y }) => zoom ? undefined : Message.StartSwipe({ x, y }))
            .on("pointerup", ({ x, y }) => Message.EndSwipe({ x, y }))
            .children(current.kind === "image"
              ? h.img.key(current.id).class(zoom ? "w-auto min-w-[200%] max-w-none" : "size-full object-contain select-none").attrs({ src: current.url, alt: label(current, index), draggable: "false" })
              : h.video.key(current.id).class("size-full object-contain")
                  .attrs({ src: current.url, controls: "true", playsinline: "true", "aria-label": label(current, index) })
                  .prop("controls", true).prop("playsInline", true).prop("autoplay", true)),
          multiple && h.div.class("flex items-center justify-center gap-5 pb-2").children(
            h.button.class(control).attrs({ type: "button", "aria-label": "Previous" }).disabled(index === 0)
              .on("click", Message.Open({ index: index - 1 })).children("‹"),
            h.button.class(control).attrs({ type: "button", "aria-label": "Next" }).disabled(index === items.length - 1)
              .on("click", Message.Open({ index: index + 1 })).children("›")),
        )),
    );
  },
});

export const MediaGallery = <M>(h: Html.H<M>, post: { id: string; media?: readonly Media[] }) =>
  post.media?.length ? Gallery(h, { key: post.id, props: { postId: post.id, items: post.media } }) : null;
