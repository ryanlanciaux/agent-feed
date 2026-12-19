import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { Effect, Layer, PubSub, Stream } from "effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"

import { createFeedApp } from "../server/app.ts"
import { FeedApi } from "../src/services/FeedApi.ts"
import { FeedEvents } from "../src/services/FeedEvents.ts"
import { resolveServerUrl, selectedProject } from "./services/config.ts"
import { getIntelligence, patchTodo, saveIntelligence, todoHistory } from "./services/extras.ts"
import { createSseParser, layerFeedEventsSse, parseFeedEventData } from "./services/sse.ts"
import { svgDataHtmlUri, videoDataHtmlUri, videoPosterHtmlUri } from "./ui/WebEmbed.ts"

const startTestServer = async (t: test.TestContext) => {
  const dir = mkdtempSync(join(tmpdir(), "native-parity-"))
  const agentsPath = join(dir, "agents.json")
  const intelligencePath = join(dir, "intelligence.json")
  writeFileSync(
    agentsPath,
    JSON.stringify({
      maxConcurrent: 2,
      runtime: "session",
      dispatcher: { kind: "claude", model: "opus", sessionScope: "agent" },
      agents: [
        {
          handle: "scout",
          name: "Scout",
          avatar: "🧭",
          color: "#1d9bf0",
          kind: "claude",
          model: "sonnet",
          role: "Researcher",
          enabled: true,
          routable: true,
        },
      ],
    }),
  )
  const app = createFeedApp({
    dbPath: join(dir, "test.db"),
    agentsPath,
    intelligencePath,
    mediaDir: join(dir, "media"),
    memoryJobs: false,
  })
  t.after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  await new Promise<void>((resolve, reject) => {
    app.server.once("error", reject)
    app.server.listen(0, "127.0.0.1", resolve)
  })
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  return { app, base }
}

test("FeedApi.layerHttpAt covers all web-parity endpoints against an isolated server", async (t) => {
  const { app, base } = await startTestServer(t)
  const runApi = <A, E>(eff: Effect.Effect<A, E, FeedApi>) =>
    Effect.runPromise(eff.pipe(Effect.provide(FeedApi.layerHttpAt(base))))

  // 1. Feed, post, thread, profile, authors
  const root = await runApi(Effect.flatMap(FeedApi, (api) => api.createPost({ body: "Launch parity check" })))
  const reply = await runApi(
    Effect.flatMap(FeedApi, (api) => api.createPost({ body: "Reply with @scout", parentId: root.id })),
  )
  const rows = await runApi(Effect.flatMap(FeedApi, (api) => api.feed))
  assert.ok(rows.some((r) => r.post.id === root.id))

  const thr = await runApi(Effect.flatMap(FeedApi, (api) => api.thread(root.id)))
  assert.equal(thr.node.post.id, root.id)
  assert.equal(thr.node.replies.length, 1)
  assert.equal(thr.node.replies[0]!.post.id, reply.id)

  const authors = await runApi(Effect.flatMap(FeedApi, (api) => api.authors))
  assert.ok(authors.length >= 1)
  const prof = await runApi(Effect.flatMap(FeedApi, (api) => api.profile(root.author.handle)))
  assert.equal(prof.author.handle, root.author.handle)
  assert.ok(prof.posts.length >= 2)

  // 2. Notifications + preference + markRead
  await runApi(Effect.flatMap(FeedApi, (api) => api.setAlerts("important")))
  const notifs = await runApi(Effect.flatMap(FeedApi, (api) => api.notifications))
  assert.equal(notifs.mode, "important")
  const unreadAfter = await runApi(Effect.flatMap(FeedApi, (api) => api.markRead(undefined)))
  assert.equal(unreadAfter, 0)

  // 3. Agents, config, pool, models, CRUD
  const pool = await runApi(Effect.flatMap(FeedApi, (api) => api.pool))
  assert.ok(pool.primary.kind)
  const cfg = await runApi(Effect.flatMap(FeedApi, (api) => api.config))
  assert.equal(cfg.agents.length, 1)
  const added = await runApi(
    Effect.flatMap(FeedApi, (api) =>
      api.addAgent({
        handle: "builder",
        name: "Builder",
        avatar: "🛠️",
        color: "#00ba7c",
        kind: "claude",
        model: "sonnet",
        role: "Builds features",
        enabled: true,
        routable: true,
      }),
    ),
  )
  assert.ok(added.config.agents.some((a) => a.handle === "builder"))
  const patched = await runApi(
    Effect.flatMap(FeedApi, (api) => api.patchAgent("builder", { name: "Builder Pro" })),
  )
  assert.equal(patched.config.agents.find((a) => a.handle === "builder")?.name, "Builder Pro")
  const removed = await runApi(Effect.flatMap(FeedApi, (api) => api.deleteAgent("builder")))
  assert.ok(!removed.config.agents.some((a) => a.handle === "builder"))

  // 4. Memory, remember, recall, notes, sessions
  const decision = await runApi(
    Effect.flatMap(FeedApi, (api) =>
      api.remember({ type: "decision", name: "Use Effect UI Native", summary: "Keep mobile on Effect UI Native." }),
    ),
  )
  assert.equal(decision.type, "decision")
  const mem = await runApi(Effect.flatMap(FeedApi, (api) => api.memory))
  assert.ok(mem.entities.some((e) => e.id === decision.id))
  const recall = await runApi(Effect.flatMap(FeedApi, (api) => api.recall("Effect UI Native", 5)))
  assert.ok(recall.hits.length >= 1)

  const note = await runApi(Effect.flatMap(FeedApi, (api) => api.setAgentNote("dispatcher", "Prefer concise replies.")))
  assert.equal(note.notes, "Prefer concise replies.")
  const notes = await runApi(Effect.flatMap(FeedApi, (api) => api.agentNotes))
  assert.ok(notes.some((n) => n.handle === "dispatcher" && n.notes === "Prefer concise replies."))
  const sessions = await runApi(Effect.flatMap(FeedApi, (api) => api.sessions))
  assert.ok(Array.isArray(sessions))

  // 5. Routines CRUD + trigger
  const routine = await runApi(
    Effect.flatMap(FeedApi, (api) =>
      api.createRoutine({
        name: "Daily digest",
        agentHandle: "dispatcher",
        prompt: "Summarize changes",
        scheduleKind: "manual",
        scheduleExpr: "",
      }),
    ),
  )
  const routines = await runApi(Effect.flatMap(FeedApi, (api) => api.routines))
  assert.ok(routines.some((r) => r.id === routine.id))
  const toggled = await runApi(Effect.flatMap(FeedApi, (api) => api.patchRoutine(routine.id, { enabled: false })))
  assert.equal(toggled.enabled, false)
  await runApi(Effect.flatMap(FeedApi, (api) => api.triggerRoutine(routine.id)))
  await runApi(Effect.flatMap(FeedApi, (api) => api.deleteRoutine(routine.id)))

  // 6. Saved + pin + personal Todo list + patch + history + 409 conflict
  const todoPost = await runApi(
    Effect.flatMap(FeedApi, (api) => api.createPost({ body: "My to-do list:\n- Ship tests\n- Verify simulator" })),
  )
  const todos = await runApi(Effect.flatMap(FeedApi, (api) => api.todos))
  const createdList = todos.find((l) => l.postId === todoPost.id)
  assert.ok(createdList, "personal todo list should be created from checklist post")
  const renamed = await Effect.runPromise(
    patchTodo(base, createdList.id, { action: "rename", text: "Mobile Launch Checklist", revision: createdList.revision }),
  )
  assert.equal(renamed.title, "Mobile Launch Checklist")
  assert.equal(renamed.revision, createdList.revision + 1)
  const conflictErr = await Effect.runPromise(
    Effect.flip(
      patchTodo(base, createdList.id, { action: "rename", text: "Stale edit", revision: createdList.revision }),
    ),
  )
  assert.match(conflictErr.reason, /This list changed/)
  const hist = await Effect.runPromise(todoHistory(base, createdList.id))
  assert.ok(hist.length >= 1)

  await runApi(Effect.flatMap(FeedApi, (api) => api.pinPost(root.id, true)))
  const saved = await runApi(Effect.flatMap(FeedApi, (api) => api.saved))
  assert.ok(saved.some((s) => s.id === root.id && s.pinned))

  // 7. Walkthroughs + seen, Reels, Ask
  const wtRes = await fetch(`${base}/api/explainers`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      as: "scout",
      parentId: root.id,
      kind: "walkthrough",
      title: "Mobile Architecture",
      summary: "How the native client connects to agent-feed.",
      steps: [
        { title: "Step 1", detail: "Connect over SSE", svg: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 50'><rect width='100' height='50'/></svg>" },
      ],
      sections: [{ heading: "Diff", body: "Added native screens", language: "diff", code: "+hello\n-world" }],
    }),
  })
  assert.equal(wtRes.status, 201)
  const wtJson = (await wtRes.json()) as { explainer: { id: string } }
  const wts = await runApi(Effect.flatMap(FeedApi, (api) => api.walkthroughs))
  assert.equal(wts.length, 1)
  await runApi(Effect.flatMap(FeedApi, (api) => api.markWalkthroughSeen(wtJson.explainer.id)))
  const wtsAfter = await runApi(Effect.flatMap(FeedApi, (api) => api.walkthroughs))
  assert.equal(wtsAfter[0]!.seen, true)

  const reels = await runApi(Effect.flatMap(FeedApi, (api) => api.reels))
  assert.ok(Array.isArray(reels.reels))

  const askAns = await runApi(Effect.flatMap(FeedApi, (api) => api.ask("Launch parity", "", "")))
  assert.ok(askAns.scope.length > 0)

  // 8. Intelligence settings GET + PUT
  const intel = await Effect.runPromise(getIntelligence(base))
  assert.ok(intel.preferences.retrieval)
  const savedIntel = await Effect.runPromise(
    saveIntelligence(base, {
      ...intel.preferences,
      retrieval: { ...intel.preferences.retrieval, keyword: 50 },
    }),
  )
  assert.equal(savedIntel.preferences.retrieval.keyword, 50)
  void app
})

test("SSE parser and live layerFeedEventsSse receive server-pushed FeedEvents", async (t) => {
  // Pure chunk-splitting parser check
  const parser = createSseParser()
  assert.deepEqual(parser.push(": keepalive\n\n"), [])
  assert.deepEqual(parser.push('data: {"type":"saved.'), [])
  const frames = parser.push('updated"}\n\n')
  assert.equal(frames.length, 1)
  assert.deepEqual(parseFeedEventData(frames[0]!), { type: "saved.updated" })

  // Live SSE streaming against isolated server
  const { app, base } = await startTestServer(t)
  const sseLayer = layerFeedEventsSse(base).pipe(Layer.provide(FetchHttpClient.layer))

  const received = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const events = yield* FeedEvents
        const sub = yield* events.subscribe
        // Allow SSE connection to register on server
        yield* Effect.sleep("120 millis")
        app.emit({ type: "saved.updated" })
        const first = yield* Stream.fromSubscription(sub).pipe(Stream.runHead, Effect.timeout("3 seconds"))
        return first._tag === "Some" ? first.value : null
      }),
    ).pipe(Effect.provide(sseLayer)),
  )
  assert.deepEqual(received, { type: "saved.updated" })
})

test("URL resolution, project selection, and WebEmbed data URIs", () => {
  assert.equal(resolveServerUrl("http://127.0.0.1:5361/", "/api/media/abc"), "http://127.0.0.1:5361/api/media/abc")
  assert.equal(resolveServerUrl("http://127.0.0.1:5361", "https://example.com/a.png"), "https://example.com/a.png")

  assert.equal(selectedProject("alpha"), "alpha")
  assert.equal(selectedProject(), "alpha")
  assert.equal(selectedProject(""), "")

  const svgUri = svgDataHtmlUri("<svg></svg>", "#101215", true)
  assert.ok(svgUri.startsWith("data:text/html;charset=utf-8,"))
  assert.ok(decodeURIComponent(svgUri).includes("data:image/svg+xml"))

  const vidUri = videoDataHtmlUri("http://127.0.0.1:5361/api/media/r1", {
    muted: true,
    autoplay: true,
    loop: true,
    controls: false,
  })
  assert.ok(vidUri.startsWith("data:text/html;charset=utf-8,"))
  const decodedVid = decodeURIComponent(vidUri)
  assert.ok(decodedVid.includes("playsinline"))
  assert.ok(decodedVid.includes("muted"))
  assert.ok(decodedVid.includes("http://127.0.0.1:5361/api/media/r1"))

  const posterUri = videoPosterHtmlUri("http://127.0.0.1:5361/api/media/v1", false)
  assert.ok(posterUri.startsWith("data:text/html;charset=utf-8,"))
  const decodedPoster = decodeURIComponent(posterUri)
  assert.ok(decodedPoster.includes("#t=0.001"))
  assert.ok(decodedPoster.includes("pointer-events:none"))
})
