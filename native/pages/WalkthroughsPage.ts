import { Command, UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { Link, RefreshControl } from "@effect/ui-native/kit"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"

import { relativeTime } from "../../src/domain/Feed.ts"
import { GetWalkthroughs } from "../../src/queries/Walkthroughs.ts"
import { postHref } from "../../src/routes.ts"
import { PageHeader } from "../components/PageHeader.ts"
import { RefreshAll } from "../services/sse.ts"
import { colors, ErrorNoticeView, inputStyle, LoadingRowsView, PillBadge, rowStyle } from "../ui/theme.ts"

const Message = UiSchema.TaggedEnum({
  Search: { text: Schema.String },
  PullRefresh: {},
})

export const WalkthroughsPage = Native.component({
  name: "WalkthroughsPage",
  props: Schema.Struct({ now: Schema.Number }),
  model: Schema.Struct({ text: Schema.String }),
  message: Message,
  queries: { items: { query: GetWalkthroughs, args: () => ({}) } },
}).make({
  init: () => ({ text: "" }),
  update: {
    Search: ($, { text }) => $.evolve({ text }),
    PullRefresh: ($) => $.run(RefreshAll.make({}).pipe(Command.asNoop)),
  },
  view: (h, model) =>
    h.view.style({ flex: 1, backgroundColor: colors.bg }).children(
      PageHeader(h, { key: "wt-header", props: { title: "Walkthroughs", back: true } }),
      h.scroll.style({ flex: 1 }).children(
        RefreshControl(h)
          .refreshing(AsyncResult.isWaiting(h.queries.items))
          .style({ tintColor: colors.accent })
          .on("refresh", Message.PullRefresh()),
        AsyncResult.match(h.queries.items, {
          onInitial: () => LoadingRowsView(h, "Loading walkthroughs…"),
          onFailure: ({ cause }) => ErrorNoticeView(h, "Couldn't load walkthroughs.", String(cause)),
          onSuccess: ({ value }) => {
            const q = model.text.trim().toLowerCase()
            const items = value.filter((item) => `${item.title} ${item.summary}`.toLowerCase().includes(q))
            return h.view.style({ paddingBottom: 80 }).children(
              value.length > 0
                ? h.view
                    .style({ borderBottomWidth: 1, borderColor: colors.border, padding: 12 })
                    .children(
                      h.input
                        .key("wt-search")
                        .value(model.text)
                        .placeholder("Search walkthroughs")
                        .prop("placeholderTextColor", colors.muted)
                        .style({ ...inputStyle, borderRadius: 999 })
                        .on("input", ({ value: text }) => Message.Search({ text })),
                    )
                : null,
              items.length === 0
                ? h.view.style({ paddingHorizontal: 24, paddingVertical: 44, alignItems: "center" }).children(
                    h.text
                      .style({ color: colors.muted, fontSize: 14, textAlign: "center" })
                      .children(
                        q
                          ? "No matching walkthroughs."
                          : "Reply “Show me how this works” to a post. Your diagrams will appear here.",
                      ),
                  )
                : null,
              ...items.map((item) =>
                Link(h, { href: postHref(item.postId) })
                  .key(item.postId)
                  .style({
                    borderBottomWidth: 1,
                    borderColor: colors.border,
                    paddingHorizontal: 16,
                    paddingVertical: 14,
                    gap: 4,
                  })
                  .children(
                    h.view.style({ ...rowStyle, gap: 8 }).children(
                      !item.seen ? PillBadge(h, "NEW", { bg: colors.accentBg, fg: colors.accent }) : null,
                      h.text
                        .style({ color: colors.muted, fontSize: 12 })
                        .children(`${item.steps} steps · ${relativeTime(item.createdAt, h.props.now)}`),
                    ),
                    h.text.style({ color: colors.ink, fontSize: 16, fontWeight: "700" }).children(item.title),
                    h.text
                      .style({ color: colors.muted, fontSize: 14, lineHeight: 20 })
                      .prop("numberOfLines", 2)
                      .children(item.summary),
                  ),
              ),
            )
          },
        }),
      ),
    ),
})
