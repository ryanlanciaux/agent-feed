import { Command, Router, RouterStack, Subscription, UiSchema } from "@effect/ui"
import * as Native from "@effect/ui-native/Native"
import {
  KeyboardAvoidingView,
  Link,
  Modal,
  Pressable,
  SafeArea,
  Stack,
  StackSwipe,
  StackTransition,
  StatusBar,
} from "@effect/ui-native/kit"
import { Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"

import { GetAuthors } from "../src/queries/GetAuthors.ts"
import { GetNotifications } from "../src/queries/GetNotifications.ts"
import { AppRoute, homeHref, postHref } from "../src/routes.ts"
import { USER_HANDLE } from "../src/shared/api.ts"
import { Composer } from "./components/Composer.ts"
import { AgentsSettingsPage } from "./pages/AgentsSettingsPage.ts"
import { HomePage } from "./pages/HomePage.ts"
import { MemoryPage } from "./pages/MemoryPage.ts"
import { NotificationsPage } from "./pages/NotificationsPage.ts"
import { ProfilePage } from "./pages/ProfilePage.ts"
import { ReelsPage } from "./pages/ReelsPage.ts"
import { RoutinesPage } from "./pages/RoutinesPage.ts"
import { SavedPage } from "./pages/SavedPage.ts"
import { ThreadPage } from "./pages/ThreadPage.ts"
import { WalkthroughsPage } from "./pages/WalkthroughsPage.ts"
import { ActionButton, colors, rowStyle } from "./ui/theme.ts"

export const AppMessage = UiSchema.TaggedEnum({
  Navigated: { navigation: RouterStack.Navigation(AppRoute) },
  Ticked: { now: Schema.Number },
  ClickedPost: {},
  ClosedPostDialog: {},
  PostedFromDialog: { id: Schema.String },
  ClickedViewPosted: {},
  GoTab: { route: AppRoute },
})

interface NavItem {
  readonly label: string
  readonly glyph: string
  readonly route: AppRoute
  readonly active: boolean
  readonly badge: number
}

const slideTransition = StackTransition.slide({ swipeBack: StackSwipe.swipeBack() })

export const App = Native.component({
  name: "AgentFeedApp",
  props: Schema.Struct({ stack: RouterStack.Stack(AppRoute) }),
  model: Schema.Struct({
    stack: RouterStack.Stack(AppRoute),
    now: Schema.Number,
    composing: Schema.Boolean,
    posted: Schema.NullOr(Schema.String),
  }),
  message: AppMessage,
  queries: {
    authors: { query: GetAuthors, args: () => ({}) },
    notifications: { query: GetNotifications, args: () => ({}) },
  },
}).make({
  init: ($) => ({
    stack: $.props.stack,
    now: Date.now(),
    composing: false,
    posted: null,
  }),
  update: {
    Navigated: ($, { navigation }) =>
      $.evolve({
        stack: RouterStack.follow(AppRoute, $.model.stack, navigation),
        now: Date.now(),
        posted: null,
      }),
    Ticked: ($, { now }) => $.evolve({ now }),
    ClickedPost: ($) => $.evolve({ composing: true }),
    ClosedPostDialog: ($) => $.evolve({ composing: false }),
    PostedFromDialog: ($, { id }) => $.evolve({ composing: false, posted: id }),
    ClickedViewPosted: ($) => $.evolve({ posted: null }),
    GoTab: ($, { route }) => $.run(Router.Replace.make({ route }).pipe(Command.asNoop)),
  },
  subscriptions: ({ model }) => [
    RouterStack.subscription(AppRoute, model.stack, (navigation) => AppMessage.Navigated({ navigation })),
    Subscription.make(
      "clock",
      Stream.tick("30 seconds").pipe(Stream.map(() => AppMessage.Ticked({ now: Date.now() }))),
    ),
    StatusBar.configure({ style: "light-content" }),
  ],
  view: (h, model) => {
    const authors = AsyncResult.isSuccess(h.queries.authors) ? h.queries.authors.value : []
    const user = authors.find((author) => author.handle === USER_HANDLE) ?? null
    const unread = AsyncResult.isSuccess(h.queries.notifications) ? h.queries.notifications.value.unread : 0
    const topRoute = model.stack.at(-1)?.route ?? AppRoute.Home()

    const nav: ReadonlyArray<NavItem> = [
      { label: "Home", glyph: "⌂", route: AppRoute.Home(), active: topRoute._tag === "Home", badge: 0 },
      {
        label: "Alerts",
        glyph: "✦",
        route: AppRoute.Notifications(),
        active: topRoute._tag === "Notifications",
        badge: unread,
      },
      {
        label: "Agents",
        glyph: "⚙\uFE0E",
        route: AppRoute.AgentsSettings(),
        active: topRoute._tag === "AgentsSettings",
        badge: 0,
      },
      { label: "Routines", glyph: "↻", route: AppRoute.Routines(), active: topRoute._tag === "Routines", badge: 0 },
      { label: "Memory", glyph: "◈", route: AppRoute.Memory(), active: topRoute._tag === "Memory", badge: 0 },
      { label: "Reels", glyph: "▶", route: AppRoute.Reels(), active: topRoute._tag === "Reels", badge: 0 },
      {
        label: "Profile",
        glyph: "◉",
        route: AppRoute.Profile({ params: { handle: USER_HANDLE } }),
        active: topRoute._tag === "Profile" && topRoute.params.handle === USER_HANDLE,
        badge: 0,
      },
    ]

    const isReels = topRoute._tag === "Reels"
    const showFab = !isReels && topRoute._tag !== "Post"

    return SafeArea(h)
      .style({ flex: 1, backgroundColor: colors.bg })
      .children(
        h.view.style({ flex: 1 }).children(
          Stack(h, {
            entries: model.stack,
            transition: slideTransition,
            screen: (s, { route }) =>
              AppRoute.match(route, {
                Home: (r) => HomePage(s, { key: AppRoute.printPath(r), props: { now: model.now, user } }),
                Post: (r) =>
                  ThreadPage(s, { key: AppRoute.printPath(r), props: { id: r.params.id, now: model.now, user } }),
                Notifications: (r) => NotificationsPage(s, { key: AppRoute.printPath(r), props: { now: model.now } }),
                Profile: (r) =>
                  ProfilePage(s, { key: AppRoute.printPath(r), props: { handle: r.params.handle, now: model.now } }),
                AgentsSettings: (r) => AgentsSettingsPage(s, { key: AppRoute.printPath(r), props: {} }),
                Memory: (r) => MemoryPage(s, { key: AppRoute.printPath(r), props: {} }),
                Routines: (r) => RoutinesPage(s, { key: AppRoute.printPath(r), props: {} }),
                Saved: (r) => SavedPage(s, { key: AppRoute.printPath(r), props: {} }),
                Walkthroughs: (r) => WalkthroughsPage(s, { key: AppRoute.printPath(r), props: { now: model.now } }),
                Reels: (r) => ReelsPage(s, { key: AppRoute.printPath(r), props: {} }),
                NotFound: () =>
                  s.view
                    .style({ flex: 1, backgroundColor: colors.bg, alignItems: "center", justifyContent: "center", padding: 28, gap: 14 })
                    .children(
                      s.text
                        .style({ color: colors.ink, fontSize: 22, fontWeight: "800", textAlign: "center" })
                        .children("This page doesn't exist"),
                      Link(s, { href: homeHref })
                        .style({
                          borderRadius: 999,
                          backgroundColor: colors.accent,
                          paddingHorizontal: 20,
                          paddingVertical: 10,
                        })
                        .children(s.text.style({ color: colors.white, fontSize: 15, fontWeight: "700" }).children("Go home")),
                    ),
              }),
          }).style({ flex: 1, backgroundColor: colors.bg }),
          showFab
            ? Pressable(h, {
                onPress: AppMessage.ClickedPost(),
                props: { pressedStyle: { opacity: 0.75 } },
              })
                .style({
                  position: "absolute",
                  right: 16,
                  bottom: 16,
                  width: 54,
                  height: 54,
                  borderRadius: 27,
                  backgroundColor: colors.accent,
                  alignItems: "center",
                  justifyContent: "center",
                  shadowColor: "#000000",
                  shadowOpacity: 0.4,
                  shadowRadius: 8,
                  shadowOffset: { width: 0, height: 3 },
                })
                .children(h.text.style({ color: colors.white, fontSize: 24, fontWeight: "700" }).children("+"))
            : null,
          model.posted !== null
            ? h.view
                .style({
                  position: "absolute",
                  left: 16,
                  right: 16,
                  bottom: 16,
                  ...rowStyle,
                  justifyContent: "space-between",
                  borderRadius: 12,
                  backgroundColor: colors.accent,
                  paddingHorizontal: 16,
                  paddingVertical: 12,
                })
                .children(
                  h.text.style({ color: colors.white, fontSize: 14, fontWeight: "600" }).children("Your post was sent."),
                  Link(h, { href: postHref(model.posted), onPress: AppMessage.ClickedViewPosted() }).children(
                    h.text
                      .style({
                        color: colors.white,
                        fontSize: 14,
                        fontWeight: "800",
                        textDecorationLine: "underline",
                      })
                      .children("View"),
                  ),
                )
            : null,
        ),
        !isReels
          ? h.view
              .style({
                flexDirection: "row",
                borderTopWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.bg,
                paddingVertical: 6,
              })
              .children(
                ...nav.map((item) =>
                  Pressable(h, {
                    onPress: AppMessage.GoTab({ route: item.route }),
                    props: { pressedStyle: { opacity: 0.65 } },
                  })
                    .key(item.label)
                    .style({ flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: 4, gap: 2 })
                    .children(
                      h.view.style({ alignItems: "center", justifyContent: "center" }).children(
                        h.text
                          .style({
                            color: item.active ? colors.accent : colors.muted,
                            fontSize: 18,
                            fontWeight: item.active ? "800" : "500",
                          })
                          .children(item.glyph),
                        item.badge > 0
                          ? h.view
                              .style({
                                position: "absolute",
                                top: -5,
                                right: -12,
                                minWidth: 16,
                                borderRadius: 999,
                                backgroundColor: colors.accent,
                                paddingHorizontal: 4,
                                paddingVertical: 1,
                                alignItems: "center",
                              })
                              .children(
                                h.text
                                  .style({ color: colors.white, fontSize: 10, fontWeight: "800" })
                                  .children(item.badge > 99 ? "99+" : String(item.badge)),
                              )
                          : null,
                      ),
                      h.text
                        .style({
                          color: item.active ? colors.ink : colors.muted,
                          fontSize: 10,
                          fontWeight: item.active ? "700" : "500",
                        })
                        .children(item.label),
                    ),
                ),
              )
          : null,
        model.composing
          ? Modal(h, { onRequestClose: AppMessage.ClosedPostDialog(), animationType: "slide" }).children(
              SafeArea(h).style({ flex: 1, backgroundColor: colors.bg }).children(
                KeyboardAvoidingView(h, {
                  props: { behavior: "padding" },
                  view: (k) =>
                    k.root(h.view.style({ flex: 1, backgroundColor: colors.bg })).children(
                      h.view
                        .style({
                          ...rowStyle,
                          justifyContent: "space-between",
                          paddingHorizontal: 14,
                          paddingVertical: 12,
                          borderBottomWidth: 1,
                          borderColor: colors.border,
                        })
                        .children(
                          ActionButton(h, {
                            label: "Cancel",
                            variant: "ghost",
                            compact: true,
                            onPress: AppMessage.ClosedPostDialog(),
                          }),
                          h.text.style({ color: colors.ink, fontSize: 16, fontWeight: "700" }).children("New post"),
                          h.view.style({ width: 60 }),
                        ),
                      h.scroll.style({ flex: 1 }).prop("keyboardShouldPersistTaps", "handled").children(
                        Composer(h, {
                          key: "modal-composer",
                          props: {
                            parentId: null,
                            placeholder: "What's happening?",
                            submitLabel: "Post",
                            user,
                            variant: "main",
                          },
                          onEmit: {
                            SelectedProject: () => undefined,
                            Posted: ({ post }) => AppMessage.PostedFromDialog({ id: post.id }),
                            RequestedClose: () => AppMessage.ClosedPostDialog(),
                          },
                        }),
                      ),
                    ),
                }),
              ),
            )
          : null,
      )
  },
})
