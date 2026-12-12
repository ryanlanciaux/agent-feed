import type { Html } from "@effect/ui/html";

import { homeHref } from "../routes.ts";
import { RunningStatus } from "./RunningStatus.ts";
import { Icon } from "./Icon.ts";

export const PageHeader = <M>(h: Html.H<M>, options: { readonly title: string; readonly subtitle?: string | undefined; readonly back?: boolean | undefined }) =>
  h.header
    .class("sticky top-0 z-20 flex h-[53px] items-center gap-6 border-b border-border bg-black/65 px-4 backdrop-blur-md")
    .children(
      options.back === true &&
        h.a
          .class("-ml-2 rounded-full p-2 transition-colors hover:bg-white/10")
          .attrs({ href: homeHref, "aria-label": "Back to home" })
          .children(Icon(h, "back", "size-5")),
      h.div.class("min-w-0 flex-1").children(
        h.h1.class("truncate text-xl leading-6 font-bold").children(options.title),
        options.subtitle !== undefined && h.p.class("truncate text-[13px] text-muted-foreground").children(options.subtitle),
      ),
      RunningStatus(h, {}),
    );

export const LoadingRows = <M>(h: Html.H<M>, count = 3) =>
  h.div.attrs({ role: "status", "aria-label": "Loading" }).children(
    Array.from({ length: count }, (_, index) =>
      h.div.key(String(index)).class("flex gap-3 border-b border-border px-4 py-3").children(
        h.div.class("size-10 shrink-0 animate-pulse rounded-full bg-white/10"),
        h.div.class("flex-1 space-y-2 py-1").children(
          h.div.class("h-3 w-1/3 animate-pulse rounded bg-white/10"),
          h.div.class("h-3 w-5/6 animate-pulse rounded bg-white/10"),
          h.div.class("h-3 w-2/3 animate-pulse rounded bg-white/10"),
        ),
      ),
    ),
  );

export const ErrorNotice = <M>(h: Html.H<M>, message: string, detail: string) =>
  h.div.class("px-4 py-10 text-center").attr("role", "alert").children(
    h.p.class("text-[15px] font-bold").children(message),
    h.p.class("mt-1 text-[13px] text-muted-foreground").children(detail),
  );
