import { Effect, Schema } from "effect"

import { FeedError } from "../../src/domain/Feed.ts"
import { IntelligenceStatus, type Capability, type Preferences } from "../../src/shared/intelligence.ts"
import { TodoList, type TodoPatch } from "../../src/shared/todos.ts"

const TodoHistorySchema = Schema.Array(TodoList)

const fetchJson = async <A>(
  url: string,
  init: RequestInit,
  schema: Schema.Codec<A>,
  fallbackError: string,
): Promise<A> => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15_000)
  try {
    const response = await fetch(url, { ...init, signal: controller.signal })
    if (response.status === 409) {
      throw new Error("This list changed. Review the latest version and try again.")
    }
    const data: unknown = await response.json().catch(() => null)
    if (!response.ok) {
      if (data && typeof data === "object" && "error" in data && typeof data.error === "string") {
        throw new Error(data.error)
      }
      throw new Error(`${fallbackError} (${response.status})`)
    }
    return Schema.decodeUnknownSync(schema)(data)
  } catch (error) {
    if (controller.signal.aborted) throw new Error("Request timed out.")
    throw error instanceof Error ? error : new Error(fallbackError)
  } finally {
    clearTimeout(timer)
  }
}

export const patchTodo = (base: string, id: string, patch: TodoPatch): Effect.Effect<TodoList, FeedError> =>
  Effect.tryPromise({
    try: () =>
      fetchJson(
        `${base.replace(/\/+$/, "")}/api/todos/${encodeURIComponent(id)}`,
        { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(patch) },
        TodoList,
        "Couldn't save changes. Try again.",
      ),
    catch: (cause) => new FeedError({ reason: cause instanceof Error ? cause.message : String(cause) }),
  })

export const todoHistory = (base: string, id: string): Effect.Effect<ReadonlyArray<TodoList>, FeedError> =>
  Effect.tryPromise({
    try: () =>
      fetchJson(
        `${base.replace(/\/+$/, "")}/api/todos/${encodeURIComponent(id)}/history`,
        { method: "GET" },
        TodoHistorySchema,
        "Couldn't load history. Try again.",
      ),
    catch: (cause) => new FeedError({ reason: cause instanceof Error ? cause.message : String(cause) }),
  })

export const sendTodoTask = (
  base: string,
  id: string,
  task: { readonly revision: number; readonly itemId: string },
): Effect.Effect<TodoList, FeedError> =>
  Effect.tryPromise({
    try: () =>
      fetchJson(
        `${base.replace(/\/+$/, "")}/api/todos/${encodeURIComponent(id)}/send`,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(task) },
        TodoList,
        "Couldn't send task. Try again.",
      ),
    catch: (cause) => new FeedError({ reason: cause instanceof Error ? cause.message : String(cause) }),
  })

export const getIntelligence = (base: string): Effect.Effect<IntelligenceStatus, FeedError> =>
  Effect.tryPromise({
    try: () =>
      fetchJson(
        `${base.replace(/\/+$/, "")}/api/intelligence`,
        { method: "GET" },
        IntelligenceStatus,
        "Couldn't load intelligence settings.",
      ),
    catch: (cause) => new FeedError({ reason: cause instanceof Error ? cause.message : String(cause) }),
  })

export const saveIntelligence = (base: string, preferences: Preferences): Effect.Effect<IntelligenceStatus, FeedError> =>
  Effect.tryPromise({
    try: () =>
      fetchJson(
        `${base.replace(/\/+$/, "")}/api/intelligence`,
        { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(preferences) },
        IntelligenceStatus,
        "Couldn't save intelligence settings.",
      ),
    catch: (cause) => new FeedError({ reason: cause instanceof Error ? cause.message : String(cause) }),
  })

export const testIntelligence = (
  base: string,
  capability: Capability,
  preferences: Preferences,
): Effect.Effect<IntelligenceStatus, FeedError> =>
  Effect.tryPromise({
    try: () =>
      fetchJson(
        `${base.replace(/\/+$/, "")}/api/intelligence/test`,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ capability, preferences }) },
        IntelligenceStatus,
        "Intelligence test failed.",
      ),
    catch: (cause) => new FeedError({ reason: cause instanceof Error ? cause.message : String(cause) }),
  })
