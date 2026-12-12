/// <reference lib="dom" />
import { postHref } from "../routes.ts";
import type { Notification as FeedNotification } from "../domain/Feed.ts";

export function desktopEnabled() {
  try { return Notification.permission === "granted" && localStorage.getItem("feed.alerts") === "on"; }
  catch { return false; }
}

export async function toggleDesktop() {
  if (!desktopEnabled() && await Notification.requestPermission() !== "granted") throw new Error("Browser permission required");
  localStorage.setItem("feed.alerts", desktopEnabled() ? "off" : "on");
  return desktopEnabled();
}

export function notifyInBackground({ post }: FeedNotification) {
  if (!document.hidden || !desktopEnabled()) return;
  try {
    // Keep task text, project names and agent handles off the lock screen.
    const title = post.attention === "ask" ? "A decision is needed" : post.attention === "failed" ? "An agent needs help" :
      post.final ? "A result is ready" : "New agent update";
    const notice = new Notification(title, { tag: post.id, body: "Open agent-feed to view the thread." });
    notice.onclick = () => { window.focus(); location.assign(postHref(post.id)); notice.close(); };
  } catch { /* Some mobile browsers only support service worker notifications. */ }
}
