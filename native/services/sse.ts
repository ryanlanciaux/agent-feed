import { Command } from "@effect/ui"
import { Effect, Layer, PubSub, Schema, Stream } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"

import { FeedEvent } from "../../src/domain/Feed.ts"
import { FeedEvents, type LiveEvent } from "../../src/services/FeedEvents.ts"
import { ApiPaths } from "../../src/shared/api.ts"

const decodeEvent = Schema.decodeUnknownOption(Schema.fromJsonString(FeedEvent))

export interface SseParser {
  readonly push: (chunk: string) => ReadonlyArray<string>
  readonly flush: () => ReadonlyArray<string>
}

export const createSseParser = (): SseParser => {
  let buffer = ""
  let dataLines: Array<string> = []

  const dispatch = (out: Array<string>): void => {
    if (dataLines.length === 0) return
    out.push(dataLines.join("\n"))
    dataLines = []
  }

  const processLine = (rawLine: string, out: Array<string>): void => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine
    if (line === "") {
      dispatch(out)
      return
    }
    if (line.startsWith(":")) return
    if (line.startsWith("data:")) {
      const value = line.slice(5)
      dataLines.push(value.startsWith(" ") ? value.slice(1) : value)
    }
  }

  return {
    push: (chunk: string) => {
      const out: Array<string> = []
      buffer += chunk
      let nl = buffer.indexOf("\n")
      while (nl !== -1) {
        processLine(buffer.slice(0, nl), out)
        buffer = buffer.slice(nl + 1)
        nl = buffer.indexOf("\n")
      }
      return out
    },
    flush: () => {
      const out: Array<string> = []
      if (buffer.length > 0) {
        processLine(buffer, out)
        buffer = ""
      }
      dispatch(out)
      return out
    },
  }
}

export const parseFeedEventData = (raw: string): FeedEvent | null => {
  const decoded = decodeEvent(raw)
  return decoded._tag === "Some" ? decoded.value : null
}

/**
 * Provides `FeedEvents` over SSE (`GET /api/events`) using `HttpClient` streaming
 * (backed by `NativeHttpClient.layer` on mobile or `FetchHttpClient.layer` in Node tests).
 * Automatically reconnects with backoff and publishes `{ type: "Reconnected" }` after reconnects.
 */
export const layerFeedEventsSse = (baseUrl: string) =>
  Layer.effect(
    FeedEvents,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient
      const pubsub = yield* PubSub.unbounded<LiveEvent>()
      const url = `${baseUrl.replace(/\/+$/, "")}${ApiPaths.events}`

      const connectOnce = (hasConnectedBefore: boolean) =>
        Effect.scoped(
          Effect.gen(function* () {
            const req = HttpClientRequest.get(url).pipe(
              HttpClientRequest.setHeader("accept", "text/event-stream"),
              HttpClientRequest.setHeader("cache-control", "no-cache"),
            )
            const response = yield* client.execute(req)
            if (response.status < 200 || response.status >= 300) {
              return yield* Effect.fail(new Error(`SSE HTTP ${response.status}`))
            }
            if (hasConnectedBefore) {
              yield* PubSub.publish(pubsub, { type: "Reconnected" })
            }
            const parser = createSseParser()
            const decoder = new TextDecoder()
            yield* Stream.runForEach(response.stream, (bytes) =>
              Effect.gen(function* () {
                const text = decoder.decode(bytes, { stream: true })
                for (const raw of parser.push(text)) {
                  const event = parseFeedEventData(raw)
                  if (event !== null) yield* PubSub.publish(pubsub, event)
                }
              }),
            )
            const tail = decoder.decode()
            for (const raw of [...parser.push(tail), ...parser.flush()]) {
              const event = parseFeedEventData(raw)
              if (event !== null) yield* PubSub.publish(pubsub, event)
            }
          }),
        )

      const loop = Effect.gen(function* () {
        let connectedOnce = false
        let delayMs = 1000
        while (true) {
          const result = yield* connectOnce(connectedOnce).pipe(
            Effect.as("ended" as const),
            Effect.catch(() => Effect.succeed("failed" as const)),
          )
          if (result === "ended") {
            connectedOnce = true
            delayMs = 1000
          } else {
            connectedOnce = true
            delayMs = Math.min(5000, delayMs * 2)
          }
          yield* Effect.sleep(`${delayMs} millis`)
        }
      })

      yield* Effect.forkScoped(loop)

      return {
        subscribe: PubSub.subscribe(pubsub),
        publish: (event: LiveEvent) => PubSub.publish(pubsub, event).pipe(Effect.asVoid),
      }
    }),
  )

export class RefreshAll extends Command.Service<RefreshAll>()("feed-native/RefreshAll", {
  args: {},
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const events = yield* FeedEvents
      return () => events.publish({ type: "Reconnected" })
    }),
  )
}
