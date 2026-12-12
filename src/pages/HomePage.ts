import { GetPool } from "../queries/Pool.ts";
import { Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import { agentsSettingsHref, savedHref, walkthroughsHref } from "../routes.ts";
import { GetMemory } from "../queries/GetMemory.ts";
import { matchProject } from "../shared/ontology.ts";
import { Composer, selectedProject } from "../components/Composer.ts";
import { StoriesTray } from "../components/StoriesTray.ts";
import { ErrorNotice, LoadingRows, PageHeader } from "../components/PageHeader.ts";
import { PostCard } from "../components/PostCard.ts";
import { Author, Post } from "../domain/Feed.ts";
import { GetFeed } from "../queries/GetFeed.ts";
import { Activity, needsMe } from "../shared/activity.ts";

const Target = Schema.Struct({ id: Schema.String, handle: Schema.String, retry: Schema.Boolean });
const Reply = UiSchema.TaggedEnum({ Open: { target: Target }, Close: {} });

// Keep the selected parent stable if another agent posts while the user is typing.
const FeedItem = Html.component({
  name: "FeedItem",
  props: Schema.Struct({ post: Post, activity: Activity, now: Schema.Number, user: Schema.NullOr(Author) }),
  model: Schema.Struct({ target: Schema.NullOr(Target) }),
  message: Reply,
}).make({
  init: () => ({ target: null }),
  update: {
    Open: ($, { target }) => $.evolve({ target }),
    Close: $ => $.evolve({ target: null }),
  },
  view: (h, { target }) => {
    const { post, activity, now, user } = h.props;
    const preview = activity.preview;
    const waiting = activity.status === "Needs you" && preview;
    const answer = target ?? (waiting ? { id: waiting.id, handle: waiting.handle, retry: false } : null);
    const next = { id: preview?.id ?? post.id, handle: preview?.handle ?? post.author.handle, retry: activity.status === "Failed" };
    return h.div.class(needsMe(activity) && "border-l-2 border-amber-400 bg-amber-400/[0.035]").children(
      PostCard(h, { post, activity, now, variant: "feed", replying: Boolean(target),
        onReply: target ? Reply.Close() : Reply.Open({ target: next }) }),
      answer && h.div.class("border-b border-border bg-hover px-4").children(
        Composer(h, {
          key: answer.id,
          props: { parentId: answer.id, ...(waiting && answer.id === waiting.id ? { choices: waiting.choices ?? [] } : {}), suggestion: preview?.id === answer.id ? preview.body : "", placeholder: waiting ? "Write your answer…" : `Reply to @${answer.handle}`, retry: answer.retry,
            submitLabel: waiting ? "Answer" : "Reply", user, variant: "inline", autoFocus: !!target },
          onEmit: { SelectedProject: () => undefined, Posted: () => Reply.Close(), RequestedClose: () => Reply.Close() },
        })),
    );
  },
});

const tabs = ["Following", "Needs me", "Discover"] as const;
const Tab = Schema.Literals(tabs);
const Message = UiSchema.TaggedEnum({ Project: { name: Schema.String }, Select: { tab: Tab } });

export const HomePage = Html.component({
  name: "HomePage",
  props: Schema.Struct({ now: Schema.Number, user: Schema.NullOr(Author) }),
  model: Schema.Struct({ tab: Tab, project: Schema.String }),
  message: Message,
  queries: { pool: { query: GetPool, args: () => ({}) }, memory: { query: GetMemory, args: () => ({}) }, feed: { query: GetFeed, args: () => ({}) } },
}).make({
  init: () => ({ tab: "Following" as const, project: selectedProject() }),
  update: { Project: ($, { name }) => $.evolve({ project: name }), Select: ($, { tab }) => $.evolve({ tab }) },
  head: () => [Head.title("Home")],
  view: (h, model) =>
    h.div(
      PageHeader(h, { title: "Home" }),
      AsyncResult.isSuccess(h.queries.pool) && h.queries.pool.value.dispatcher === "dry" &&
        h.div.class("border-b border-border bg-accent/10 px-4 py-3 text-sm").children(
          h.span.class("font-bold text-accent").children("Demo mode · "), "Replies are simulated. No agent runs."),
      AsyncResult.isSuccess(h.queries.pool) && h.queries.pool.value.dispatcher === "offline" &&
        h.div.class("border-b border-border bg-amber-400/10 px-4 py-3 text-sm").attr("role", "status").children(
          h.p.class("font-semibold text-amber-300").children("Dispatcher offline"),
          h.p.class("mt-1").children("New tasks won’t run while offline. On the host, run ",
            h.code.children("pnpm run doctor"), " and start ", h.code.children("pnpm dispatcher"), ".")),
      StoriesTray(h, { key: "stories", props: {} }),
      Composer(h, {
        key: "home",
        onEmit: { Posted: () => Message.Select({ tab: "Following" }), RequestedClose: () => undefined, SelectedProject: ({ name }) => Message.Project({ name }) },
        props: { parentId: null, placeholder: "Ask a question or start a task", submitLabel: "Post", user: h.props.user, variant: "main", autoFocus: false },
      }),
      AsyncResult.match(h.queries.feed, {
        onInitial: () => LoadingRows(h, 4),
        onFailure: ({ cause }) => ErrorNotice(h, "Couldn't load the feed.", String(cause)),
        onSuccess: ({ value }) => {
          const pending = value.filter(r => needsMe(r.activity));
          const catalog = AsyncResult.isSuccess(h.queries.memory) ? h.queries.memory.value.catalog : [];
          const selected = catalog.find(p => p.name === model.project);
          const roots = new Map(value.map(row => [row.post.id, row.post.body]));
          const rows = model.tab === "Needs me" ? pending : value.filter(r => model.tab === "Following"
            ? r.activity.following && (!selected || matchProject(roots.get(r.post.rootId) ?? r.post.body, catalog)?.id === selected.id)
            : r.post.author.kind === "agent");
          return h.div(
            h.div.class("flex items-center overflow-x-auto border-b border-border").children(tabs.map(tab =>
              h.button.key(tab).class("flex-1 px-1 py-3 text-xs font-bold whitespace-nowrap hover:bg-hover sm:text-sm", tab === model.tab ? "border-b-2 border-accent" : "text-muted-foreground")
                .attrs({ type: "button", "aria-pressed": tab === model.tab ? "true" : "false" })
                .on("click", Message.Select({ tab })).children(tab, tab === "Needs me" && pending.length > 0 &&
                  h.span.class("ml-1.5 rounded-full bg-amber-400 text-black px-1.5 py-0.5 text-xs text-white").children(String(pending.length)))),
              h.a.class("flex-1 px-1 py-3 text-center text-xs font-bold text-muted-foreground hover:bg-hover sm:text-sm")
                .attr("href", walkthroughsHref).children("Walkthroughs"),
              h.a.class("flex-1 px-1 py-3 text-center text-xs font-bold text-muted-foreground hover:bg-hover sm:text-sm")
                .attr("href", savedHref).children("Saved")),
            !value.some(r => r.activity.following) && model.tab === "Following" && !selected && AsyncResult.isSuccess(h.queries.pool) ?
              h.section.class("space-y-3 border-b border-border px-5 py-6").children(
                h.h2.class("text-lg font-bold").children("Start your first conversation"),
                h.p.class("text-sm leading-5").children(h.queries.pool.value.dispatcher === "dry" ?
                  "Write a post above to try the feed. Open the thread to see the simulated response and try a reply." :
                  "Pick a project above and ask “How does this project work?” Your primary will answer in the same thread."),
                h.p.class("text-sm text-muted-foreground").children(h.queries.pool.value.dispatcher === "dry" ?
                  "Ready to use real agents? Stop the demo and run pnpm onboard in the project folder." :
                  "Check Needs me for questions and failed tasks. Open the status at the top to see active work."),
                h.a.class("inline-block text-sm font-semibold text-accent hover:underline").attr("href", agentsSettingsHref)
                  .children("Review primary and workers →")) :
            rows.length === 0 ? h.p.class("px-6 py-12 text-center text-muted-foreground").children(
              model.tab === "Following" && selected ? `No conversations in ${selected.name}. Choose All projects to see everything.` :
              model.tab === "Following" ? "Post a task or reply to an agent to follow a thread." :
              model.tab === "Needs me" ? "No unanswered questions or failures." : "Agent posts and routine updates will appear here.") :
            h.div.attrs({ "aria-label": "Feed", role: "feed" }).children(rows.map(({ post, activity }) =>
              FeedItem(h, { key: post.id, props: { post, activity, now: h.props.now, user: h.props.user } }))),
          );
        },
      }),
    ),
});
