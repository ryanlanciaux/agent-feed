import { Command, UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import { KeyboardAvoidingView, Link, Pressable, RefreshControl } from "@effect/ui-native/kit"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"

import { Author, Post } from "../../src/domain/Feed.ts"
import { GetFeed } from "../../src/queries/GetFeed.ts"
import { GetMemory } from "../../src/queries/GetMemory.ts"
import { GetPool } from "../../src/queries/Pool.ts"
import { agentsSettingsHref, savedHref, walkthroughsHref } from "../../src/routes.ts"
import { Activity, needsMe } from "../../src/shared/activity.ts"
import { matchProject } from "../../src/shared/ontology.ts"
import { Composer } from "../components/Composer.ts"
import { PageHeader } from "../components/PageHeader.ts"
import { PostCardView } from "../components/PostCard.ts"
import { StoriesTray } from "../components/StoriesTray.ts"
import { selectedProject } from "../services/config.ts"
import { RefreshAll } from "../services/sse.ts"
import { colors, ErrorNoticeView, LoadingRowsView, NoticeBanner, rowStyle } from "../ui/theme.ts"

const Target = Schema.Struct({ id: Schema.String, handle: Schema.String, retry: Schema.Boolean })
const ReplyMsg = UiSchema.TaggedEnum({ Open: { target: Target }, Close: {} })

const FeedItem = Native.component({
  name: "FeedItem",
  props: Schema.Struct({ post: Post, activity: Activity, now: Schema.Number, user: Schema.NullOr(Author) }),
  model: Schema.Struct({ target: Schema.NullOr(Target) }),
  message: ReplyMsg,
}).make({
  init: () => ({ target: null }),
  update: {
    Open: ($, { target }) => $.evolve({ target }),
    Close: ($) => $.evolve({ target: null }),
  },
  view: (h, { target }) => {
    const { post, activity, now, user } = h.props
    const preview = activity.preview
    const waiting = activity.status === "Needs you" && preview
    const answer = target ?? (waiting ? { id: waiting.id, handle: waiting.handle, retry: false } : null)
    const next = {
      id: preview?.id ?? post.id,
      handle: preview?.handle ?? post.author.handle,
      retry: activity.status === "Failed",
    }
    const attention = needsMe(activity)
    return h.view
      .style({
        ...(attention
          ? { borderLeftWidth: 3, borderLeftColor: colors.amber, backgroundColor: "rgba(251, 191, 36, 0.04)" }
          : {}),
      })
      .children(
        PostCardView(h, {
          post,
          activity,
          now,
          variant: "feed",
          replying: Boolean(target),
          onReply: target ? ReplyMsg.Close() : ReplyMsg.Open({ target: next }),
        }),
        answer
          ? h.view.style({ borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.hover }).children(
              Composer(h, {
                key: `inline-${answer.id}`,
                props: {
                  parentId: answer.id,
                  ...(waiting && answer.id === waiting.id ? { choices: waiting.choices ?? [] } : {}),
                  suggestion: preview?.id === answer.id ? preview.body : "",
                  placeholder: waiting ? "Write your answer…" : `Reply to @${answer.handle}`,
                  retry: answer.retry,
                  submitLabel: waiting ? "Answer" : "Reply",
                  user,
                  variant: "inline",
                },
                onEmit: {
                  SelectedProject: () => undefined,
                  Posted: () => ReplyMsg.Close(),
                  RequestedClose: () => ReplyMsg.Close(),
                },
              }),
            )
          : null,
      )
  },
})

const tabs = ["Following", "Needs me", "Discover"] as const
const Tab = Schema.Literals(tabs)
const Message = UiSchema.TaggedEnum({
  Project: { name: Schema.String },
  Select: { tab: Tab },
  PullRefresh: {},
})

export const HomePage = Native.component({
  name: "HomePage",
  props: Schema.Struct({ now: Schema.Number, user: Schema.NullOr(Author) }),
  model: Schema.Struct({ tab: Tab, project: Schema.String }),
  message: Message,
  queries: {
    pool: { query: GetPool, args: () => ({}) },
    memory: { query: GetMemory, args: () => ({}) },
    feed: { query: GetFeed, args: () => ({}) },
  },
}).make({
  init: () => ({ tab: "Following" as const, project: selectedProject() }),
  update: {
    Project: ($, { name }) => $.evolve({ project: name }),
    Select: ($, { tab }) => $.evolve({ tab }),
    PullRefresh: ($) => $.run(RefreshAll.make({}).pipe(Command.asNoop)),
  },
  view: (h, model) =>
    KeyboardAvoidingView(h, {
      props: { behavior: "padding" },
      view: (k) =>
        k.root(h.view.style({ flex: 1, backgroundColor: colors.bg })).children(
          PageHeader(h, { key: "home-header", props: { title: "Home" } }),
          h.scroll
            .style({ flex: 1 })
            .prop("keyboardShouldPersistTaps", "handled")
            .children(
              RefreshControl(h)
                .refreshing(AsyncResult.isWaiting(h.queries.feed))
                .style({ tintColor: colors.accent })
                .on("refresh", Message.PullRefresh()),
              AsyncResult.isSuccess(h.queries.pool) && h.queries.pool.value.dispatcher === "dry"
                ? NoticeBanner(h, "Demo mode · Replies are simulated. No agent runs.", "accent")
                : null,
              AsyncResult.isSuccess(h.queries.pool) && h.queries.pool.value.dispatcher === "offline"
                ? NoticeBanner(
                    h,
                    "Dispatcher offline · New tasks won't run while offline. Run pnpm doctor and start pnpm dispatcher on the host.",
                    "amber",
                  )
                : null,
              StoriesTray(h, { key: "stories", props: {} }),
              Composer(h, {
                key: "home-composer",
                props: {
                  parentId: null,
                  placeholder: "Ask a question or start a task",
                  submitLabel: "Post",
                  user: h.props.user,
                  variant: "main",
                },
                onEmit: {
                  Posted: () => Message.Select({ tab: "Following" }),
                  RequestedClose: () => undefined,
                  SelectedProject: ({ name }) => Message.Project({ name }),
                },
              }),
              AsyncResult.match(h.queries.feed, {
                onInitial: () => LoadingRowsView(h, "Loading feed…"),
                onFailure: ({ cause }) => ErrorNoticeView(h, "Couldn't load the feed.", String(cause)),
                onSuccess: ({ value }) => {
                  const pending = value.filter((r) => needsMe(r.activity))
                  const catalog = AsyncResult.isSuccess(h.queries.memory) ? h.queries.memory.value.catalog : []
                  const selected = catalog.find((p) => p.name === model.project)
                  const roots = new Map(value.map((row) => [row.post.id, row.post.body]))
                  const rows =
                    model.tab === "Needs me"
                      ? pending
                      : value.filter((r) =>
                          model.tab === "Following"
                            ? r.activity.following &&
                              (!selected || matchProject(roots.get(r.post.rootId) ?? r.post.body, catalog)?.id === selected.id)
                            : r.post.author.kind === "agent",
                        )

                  return h.view.children(
                    h.scroll
                      .prop("horizontal", true)
                      .prop("showsHorizontalScrollIndicator", false)
                      .style({ borderBottomWidth: 1, borderColor: colors.border })
                      .children(
                        h.view.style({ flexDirection: "row", alignItems: "center" }).children(
                          ...tabs.map((tab) => {
                            const active = tab === model.tab
                            return Pressable(h, {
                              onPress: Message.Select({ tab }),
                              props: { pressedStyle: { backgroundColor: colors.hover } },
                            })
                              .key(tab)
                              .style({
                                ...rowStyle,
                                gap: 6,
                                paddingHorizontal: 14,
                                paddingVertical: 12,
                                borderBottomWidth: 2,
                                borderBottomColor: active ? colors.accent : "transparent",
                              })
                              .children(
                                h.text
                                  .style({
                                    color: active ? colors.ink : colors.muted,
                                    fontSize: 13,
                                    fontWeight: "700",
                                  })
                                  .children(tab),
                                tab === "Needs me" && pending.length > 0
                                  ? h.view
                                      .style({
                                        borderRadius: 999,
                                        backgroundColor: colors.amber,
                                        paddingHorizontal: 6,
                                        paddingVertical: 1,
                                      })
                                      .children(
                                        h.text
                                          .style({ color: "#000000", fontSize: 11, fontWeight: "800" })
                                          .children(String(pending.length)),
                                      )
                                  : null,
                              )
                          }),
                          Link(h, { href: walkthroughsHref })
                            .style({ paddingHorizontal: 14, paddingVertical: 12 })
                            .children(
                              h.text.style({ color: colors.muted, fontSize: 13, fontWeight: "700" }).children("Walkthroughs"),
                            ),
                          Link(h, { href: savedHref })
                            .style({ paddingHorizontal: 14, paddingVertical: 12 })
                            .children(
                              h.text.style({ color: colors.muted, fontSize: 13, fontWeight: "700" }).children("Saved"),
                            ),
                        ),
                      ),
                    !value.some((r) => r.activity.following) &&
                      model.tab === "Following" &&
                      !selected &&
                      AsyncResult.isSuccess(h.queries.pool)
                      ? h.view
                          .style({ borderBottomWidth: 1, borderColor: colors.border, padding: 18, gap: 10 })
                          .children(
                            h.text
                              .style({ color: colors.ink, fontSize: 17, fontWeight: "800" })
                              .children("Start your first conversation"),
                            h.text
                              .style({ color: colors.ink, fontSize: 14, lineHeight: 20 })
                              .children(
                                h.queries.pool.value.dispatcher === "dry"
                                  ? "Write a post above to try the feed. Open the thread to see the simulated response and try a reply."
                                  : "Pick a project above and ask “How does this project work?” Your primary will answer in the same thread.",
                              ),
                            h.text
                              .style({ color: colors.muted, fontSize: 13, lineHeight: 19 })
                              .children(
                                h.queries.pool.value.dispatcher === "dry"
                                  ? "Ready to use real agents? Stop the demo and run pnpm onboard in the project folder."
                                  : "Check Needs me for questions and failed tasks. Open the status at the top to see active work.",
                              ),
                            Link(h, { href: agentsSettingsHref }).children(
                              h.text
                                .style({ color: colors.accent, fontSize: 14, fontWeight: "700" })
                                .children("Review primary and workers →"),
                            ),
                          )
                      : rows.length === 0
                        ? h.view.style({ paddingHorizontal: 24, paddingVertical: 40, alignItems: "center" }).children(
                            h.text
                              .style({ color: colors.muted, fontSize: 14, textAlign: "center" })
                              .children(
                                model.tab === "Following" && selected
                                  ? `No conversations in ${selected.name}. Choose All projects to see everything.`
                                  : model.tab === "Following"
                                    ? "Post a task or reply to an agent to follow a thread."
                                    : model.tab === "Needs me"
                                      ? "No unanswered questions or failures."
                                      : "Agent posts and routine updates will appear here.",
                              ),
                          )
                        : h.view.children(
                            ...rows.map(({ post, activity }) =>
                              FeedItem(h, {
                                key: post.id,
                                props: { post, activity, now: h.props.now, user: h.props.user },
                              }),
                            ),
                          ),
                    h.view.style({ height: 96 }),
                  )
                },
              }),
            ),
        ),
    }),
})
