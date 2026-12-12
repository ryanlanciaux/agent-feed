import { Route } from "@effect/ui";
import { Schema } from "effect";

const Segment = Schema.String.check(Schema.isMinLength(1));

export const AppRoute = Route.union({
  Home: Route.make("/"),
  Post: Route.make("/post/:id", { params: { id: Segment } }),
  Notifications: Route.make("/notifications"),
  Profile: Route.make("/u/:handle", { params: { handle: Segment } }),
  AgentsSettings: Route.make("/settings/agents"),
  Memory: Route.make("/memory"),
  Routines: Route.make("/routines"),
  Saved: Route.make("/saved"),
  Walkthroughs: Route.make("/walkthroughs"),
  Reels: Route.make("/reels"),
  NotFound: Route.make("/*"),
});
export type AppRoute = typeof AppRoute.Type;

export const homeHref = AppRoute.print(AppRoute.Home());
export const notificationsHref = AppRoute.print(AppRoute.Notifications());
export const postHref = (id: string): string => AppRoute.print(AppRoute.Post({ params: { id } }));
export const profileHref = (handle: string): string => AppRoute.print(AppRoute.Profile({ params: { handle } }));
export const agentsSettingsHref = AppRoute.print(AppRoute.AgentsSettings());
export const memoryHref = AppRoute.print(AppRoute.Memory());
export const routinesHref = AppRoute.print(AppRoute.Routines());
export const savedHref = AppRoute.print(AppRoute.Saved());
export const walkthroughsHref = AppRoute.print(AppRoute.Walkthroughs());
export const reelsHref = AppRoute.print(AppRoute.Reels());
