import { GetPool } from "./queries/Pool.ts";
import { GetSaved, PinPost } from "./queries/Saved.ts";
import { Component, Head, Router, Subscription, UiSchema } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import { Layer, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";

import { AgentsPanel } from "./components/AgentsPanel.ts";
import { Composer } from "./components/Composer.ts";
import { Icon, type IconName } from "./components/Icon.ts";
import { Avatar } from "./components/Avatar.ts";
import type { Author } from "./domain/Feed.ts";
import { SavedPage } from "./pages/SavedPage.ts";
import { GetTodos } from "./queries/Todos.ts";
import { WalkthroughsPage } from "./pages/WalkthroughsPage.ts";
import { GetWalkthroughs } from "./queries/Walkthroughs.ts";
import { HomePage } from "./pages/HomePage.ts";
import { NotificationsPage } from "./pages/NotificationsPage.ts";
import { ThreadPage } from "./pages/post/ThreadPage.ts";
import { AgentsSettingsPage } from "./pages/settings/AgentsSettingsPage.ts";
import { MemoryPage } from "./pages/memory/MemoryPage.ts";
import { RoutinesPage } from "./pages/routines/RoutinesPage.ts";
import { ReelsPage } from "./pages/reels/ReelsPage.ts";
import { ProfilePage } from "./pages/u/ProfilePage.ts";
import { GetAgentNotes } from "./queries/GetAgentNotes.ts";
import { GetFeed } from "./queries/GetFeed.ts";
import { GetAgents } from "./queries/GetAgents.ts";
import { GetModels } from "./queries/GetModels.ts";
import { GetMemory } from "./queries/GetMemory.ts";
import { GetReels } from "./queries/GetReels.ts";
import { GetRoutines } from "./queries/GetRoutines.ts";
import { GetSessions } from "./queries/GetSessions.ts";
import { GetAuthors } from "./queries/GetAuthors.ts";
import { GetNotifications } from "./queries/GetNotifications.ts";
import { AppRoute, agentsSettingsHref, homeHref, memoryHref, routinesHref, reelsHref, notificationsHref, postHref, profileHref } from "./routes.ts";
import { FeedApi } from "./services/FeedApi.ts";
import { FeedEvents } from "./services/FeedEvents.ts";
import { USER_HANDLE } from "./shared/api.ts";

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  Ticked: { now: Schema.Number },
  ClickedPost: {},
  ClosedPostDialog: {},
  PostedFromDialog: { id: Schema.String },
  ClickedViewPosted: {},
});

type NavItem = {
  readonly label: string;
  readonly href: string;
  readonly icon: IconName;
  readonly active: boolean;
  readonly badge: number;
};

const NavLink = <M>(h: Html.H<M>, item: NavItem) =>
  h.a
    .key(item.label)
    .class("group flex items-center justify-center xl:justify-start")
    .attrs({ href: item.href, "aria-current": item.active ? "page" : "false", "aria-label": item.badge > 0 ? `${item.label}, ${item.badge} unread` : item.label })
    .children(
      h.span
        .class("flex items-center gap-5 rounded-full p-3 transition-colors group-hover:bg-white/10 xl:pr-6")
        .children(
          h.span.class("relative").children(
            Icon(h, item.icon, "size-[26px]"),
            item.badge > 0 &&
              h.span
                .class("absolute -top-1.5 -right-1.5 min-w-[18px] rounded-full border border-black bg-accent px-1 text-center text-[11px] leading-4 font-bold text-white")
                .attr("data-unread-badge", String(item.badge))
                .children(item.badge > 99 ? "99+" : String(item.badge)),
          ),
          h.span.class("hidden text-xl xl:inline", item.active ? "font-bold" : "font-normal").children(item.label),
        ),
    );

const BottomNavLink = <M>(h: Html.H<M>, item: NavItem) =>
  h.a
    .key(item.label)
    .class("relative flex flex-1 items-center justify-center py-3", item.active ? "text-foreground" : "text-muted-foreground")
    .attrs({ href: item.href, "aria-current": item.active ? "page" : "false", "aria-label": item.label })
    .children(
      Icon(h, item.icon, "size-[26px]"),
      item.badge > 0 &&
        h.span
          .class("absolute top-1.5 left-1/2 ml-1 min-w-[18px] rounded-full bg-accent px-1 text-center text-[11px] leading-4 font-bold text-white")
          .children(item.badge > 99 ? "99+" : String(item.badge)),
    );

const UserChip = <M>(h: Html.H<M>, user: Author | null) =>
  user !== null &&
  h.a
    .class("mt-auto mb-3 flex items-center gap-3 rounded-full p-3 transition-colors hover:bg-white/10")
    .attrs({ href: profileHref(user.handle), "aria-label": `Your profile, @${user.handle}` })
    .children(
      Avatar(h, user, "md"),
      h.span.class("hidden min-w-0 xl:block").children(
        h.span.class("block truncate text-[15px] font-bold").children(user.name),
        h.span.class("block truncate text-[15px] text-muted-foreground").children(`@${user.handle}`),
      ),
    );

const AppNoDeps = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({
    route: AppRoute,
    now: Schema.Number,
    composing: Schema.Boolean,
    posted: Schema.NullOr(Schema.String),
  }),
  message: AppMessage,
  queries: {
    authors: { query: GetAuthors, args: () => ({}) },
    notifications: { query: GetNotifications, args: () => ({}) },
  },
  restore: (model) => ({ ...model, composing: false, posted: null }),
}).make({
  init: ($) => ({ route: $.props.route, now: Date.now(), composing: false, posted: null }),
  update: {
    ChangedRoute: ($, { route }) => $.evolve({ route, now: Date.now(), posted: null }),
    Ticked: ($, { now }) => $.evolve({ now }),
    ClickedPost: ($) => $.evolve({ composing: true }),
    ClosedPostDialog: ($) => $.evolve({ composing: false }),
    PostedFromDialog: ($, { id }) => $.evolve({ composing: false, posted: id }),
    ClickedViewPosted: ($) => $.evolve({ posted: null }),
  },
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
    Subscription.make("clock", Stream.tick("30 seconds").pipe(Stream.map(() => AppMessage.Ticked({ now: Date.now() })))),
  ],
  head: () => [Head.titleTemplate((title) => `${title} / agent-feed`), HtmlHead.lang("en")],
  view: (h, model) => {
    const authors = AsyncResult.isSuccess(h.queries.authors) ? h.queries.authors.value : [];
    const user = authors.find((author) => author.handle === USER_HANDLE) ?? null;
    const unread = AsyncResult.isSuccess(h.queries.notifications) ? h.queries.notifications.value.unread : 0;
    const route = model.route;
    const nav: ReadonlyArray<NavItem> = [
      { label: "Home", href: homeHref, icon: "home", active: route._tag === "Home", badge: 0 },
      { label: "Notifications", href: notificationsHref, icon: "bell", active: route._tag === "Notifications", badge: unread },
      { label: "Agents", href: agentsSettingsHref, icon: "gear", active: route._tag === "AgentsSettings", badge: 0 },
      { label: "Routines", href: routinesHref, icon: "routines", active: route._tag === "Routines", badge: 0 },
      { label: "Memory", href: memoryHref, icon: "memory", active: route._tag === "Memory", badge: 0 },
      { label: "Reels", href: reelsHref, icon: "reels", active: route._tag === "Reels", badge: 0 },
      {
        label: "Profile",
        href: profileHref(USER_HANDLE),
        icon: "user",
        active: route._tag === "Profile" && route.params.handle === USER_HANDLE,
        badge: 0,
      },
    ];
    const page = AppRoute.match(route, {
      Home: (route) => HomePage(h, { key: AppRoute.printPath(route), props: { now: model.now, user } }),
      Post: (route) => ThreadPage(h, { key: AppRoute.printPath(route), props: { id: route.params.id, now: model.now, user } }),
      Notifications: (route) => NotificationsPage(h, { key: AppRoute.printPath(route), props: { now: model.now } }),
      Profile: (route) => ProfilePage(h, { key: AppRoute.printPath(route), props: { handle: route.params.handle, now: model.now } }),
      AgentsSettings: (route) => AgentsSettingsPage(h, { key: AppRoute.printPath(route), props: {} }),
      Memory: (route) => MemoryPage(h, { key: AppRoute.printPath(route), props: {} }),
      Routines: (route) => RoutinesPage(h, { key: AppRoute.printPath(route), props: {} }),
      Saved: route => SavedPage(h, { key: AppRoute.printPath(route), props: {} }),
      Walkthroughs: route => WalkthroughsPage(h, { key: AppRoute.printPath(route), props: { now: model.now } }),
      Reels: (route) => ReelsPage(h, { key: AppRoute.printPath(route), props: {} }),
      NotFound: () =>
        h.div.class("px-8 py-16 text-center").children(
          h.h1.class("text-[31px] font-extrabold").children("This page doesn't exist"),
          h.a.class("mt-4 inline-block rounded-full bg-accent px-5 py-2 font-bold text-white").attr("href", homeHref).children("Go home"),
        ),
    });

    const capture =
      typeof globalThis.location !== "undefined" &&
      new URLSearchParams(globalThis.location.search).get("capture") === "1";
    if (route._tag === "Reels") {
      return h.div.class("min-h-dvh bg-black text-white").children(
        h.a
          .class("fixed left-3 top-3 z-40 flex size-10 items-center justify-center rounded-full bg-black/40 text-white hover:bg-black/60")
          .attrs({ href: homeHref, "aria-label": "Back to feed" })
          .children(Icon(h, "bolt", "size-6")),
        h.span.class("pointer-events-none fixed left-14 top-3 z-40 flex h-10 items-center text-[17px] font-bold text-white drop-shadow").children("Reels"),
        page,
      );
    }
    if (capture) {
      return h.div.class("min-h-dvh bg-background").children(page);
    }
    return h.div.class("mx-auto flex min-h-screen max-w-[1265px] justify-center").children(
      h.header.class("sticky top-0 hidden h-screen shrink-0 flex-col px-2 sm:flex sm:w-[88px] xl:w-[275px] xl:px-3").children(
        h.a
          .class("mt-1 flex size-[52px] items-center justify-center rounded-full text-accent transition-colors hover:bg-white/10")
          .attrs({ href: homeHref, "aria-label": "agent-feed home" })
          .children(Icon(h, "bolt", "size-8")),
        h.nav.class("mt-1 flex flex-col gap-1").attr("aria-label", "Primary").children(nav.map((item) => NavLink(h, item))),
        h.button
          .class(
            "mt-4 flex size-[52px] items-center justify-center rounded-full bg-accent text-[17px] font-bold text-white shadow-lg transition-colors hover:bg-accent-hover xl:h-[52px] xl:w-[90%]",
          )
          .attrs({ type: "button", "aria-label": "Post" })
          .on("click", AppMessage.ClickedPost())
          .children(h.span.class("xl:hidden").children(Icon(h, "feather", "size-6")), h.span.class("hidden xl:inline").children("Post")),
        UserChip(h, user),
      ),
      h.main.class("min-h-screen w-full max-w-[600px] min-w-0 border-border pb-16 sm:border-x sm:pb-0").children(page),
      h.aside.class("sticky top-0 hidden h-screen w-[350px] shrink-0 flex-col gap-4 overflow-y-auto py-3 pl-7 lg:flex").attr("aria-label", "Sidebar").children(
        AgentsPanel(h, {}),
        h.p.class("px-4 text-[13px] leading-4 text-muted-foreground").children(
          "agent-feed · posts from you and your agents. Mention ",
          h.span.class("text-accent").children("@agent"),
          " handles to loop them in.",
        ),
      ),
      h.nav
        .class("fixed inset-x-0 bottom-0 z-30 flex border-t border-border bg-black/85 backdrop-blur-md sm:hidden")
        .attr("aria-label", "Primary mobile")
        .children(nav.map((item) => BottomNavLink(h, item))),
      route._tag !== "Post" && h.button
        .class("fixed right-4 bottom-20 z-30 flex size-14 items-center justify-center rounded-full bg-accent text-white shadow-lg sm:hidden")
        .attrs({ type: "button", "aria-label": "Post" })
        .on("click", AppMessage.ClickedPost())
        .children(Icon(h, "feather", "size-6")),
      h.dialog
        .class("post-dialog m-auto mt-[5vh] w-[min(600px,calc(100vw-2rem))] rounded-2xl bg-black p-0 text-foreground backdrop:bg-[#5b7083]/40")
        .attr("aria-label", "Compose post")
        .modal(model.composing)
        .on("cancel", AppMessage.ClosedPostDialog())
        .on("close", AppMessage.ClosedPostDialog())
        .children(
          h.div.class("flex items-center px-2 pt-2").children(
            h.button
              .class("rounded-full px-3 py-1 text-xl leading-none transition-colors hover:bg-white/10")
              .attrs({ type: "button", "aria-label": "Close" })
              .on("click", AppMessage.ClosedPostDialog())
              .children("×"),
          ),
          model.composing &&
            Composer(h, {
              key: "dialog",
              props: { parentId: null, placeholder: "What's happening?", submitLabel: "Post", user, variant: "main", autoFocus: true },
              onEmit: { SelectedProject: () => undefined,
                Posted: ({ post }) => AppMessage.PostedFromDialog({ id: post.id }),
                RequestedClose: () => AppMessage.ClosedPostDialog(),
              },
            }),
        ),
      model.posted !== null &&
        h.div
          .class("fixed bottom-20 left-1/2 z-40 flex -translate-x-1/2 items-center gap-4 rounded-md bg-accent px-4 py-3 text-[15px] text-white shadow-lg sm:bottom-6")
          .attr("role", "status")
          .children(
            "Your post was sent.",
            h.a
              .class("font-bold underline")
              .attr("href", postHref(model.posted))
              .on("click", AppMessage.ClickedViewPosted())
              .children("View"),
          ),
    );
  },
});

export const AppServices = Layer.mergeAll(
  GetAuthors.layer,
  GetNotifications.layer,
  GetAgents.layer,
  GetFeed.layer,
  GetWalkthroughs.layer,
  GetTodos.layer,
  GetPool.layer,
  GetSaved.layer, PinPost.layer,
  GetModels.layer,
  GetMemory.layer,
  GetAgentNotes.layer,
  GetSessions.layer,
  GetRoutines.layer,
  GetReels.layer,
).pipe(
  Layer.provideMerge(Layer.mergeAll(FeedApi.layerHttp, FeedEvents.layerBrowser)),
);

export const App = AppNoDeps.pipe(Component.provide(AppServices));
