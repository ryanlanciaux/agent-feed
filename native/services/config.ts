import { Context, Layer } from "effect"

export const defaultBaseUrl = (): string =>
  (process.env.EXPO_PUBLIC_FEED_URL || "http://127.0.0.1:5361").replace(/\/+$/, "")

export const resolveServerUrl = (base: string, path: string): string => {
  if (/^https?:\/\//i.test(path) || path.startsWith("data:")) return path
  const cleanBase = base.replace(/\/+$/, "")
  const cleanPath = path.startsWith("/") ? path : `/${path}`
  return `${cleanBase}${cleanPath}`
}

export class FeedOrigin extends Context.Service<FeedOrigin, string>()("agent-feed-native/FeedOrigin") {
  static readonly layer = (base: string = defaultBaseUrl()) =>
    Layer.succeed(FeedOrigin, base.replace(/\/+$/, ""))
}

let currentProject = ""

export const selectedProject = (name?: string): string => {
  if (name !== undefined) currentProject = name
  return currentProject
}
