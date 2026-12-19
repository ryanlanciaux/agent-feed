import * as NativeHttpClient from "@effect/ui-native/NativeHttpClient"
import { Layer } from "effect"

import { GetAgentNotes } from "../../src/queries/GetAgentNotes.ts"
import { GetAgents, GetRoutingConfig } from "../../src/queries/GetAgents.ts"
import { GetAuthors } from "../../src/queries/GetAuthors.ts"
import { GetFeed } from "../../src/queries/GetFeed.ts"
import { GetMemory } from "../../src/queries/GetMemory.ts"
import { GetModels } from "../../src/queries/GetModels.ts"
import { GetNotifications } from "../../src/queries/GetNotifications.ts"
import { GetProfile } from "../../src/queries/GetProfile.ts"
import { GetReels } from "../../src/queries/GetReels.ts"
import { GetRoutines } from "../../src/queries/GetRoutines.ts"
import { GetSessions } from "../../src/queries/GetSessions.ts"
import { GetThread } from "../../src/queries/GetThread.ts"
import { MarkReelSeen } from "../../src/queries/MarkReelSeen.ts"
import { GetPool } from "../../src/queries/Pool.ts"
import { GetSaved, PinPost } from "../../src/queries/Saved.ts"
import { GetTodos } from "../../src/queries/Todos.ts"
import { GetWalkthroughs, MarkWalkthroughSeen } from "../../src/queries/Walkthroughs.ts"
import { FeedApi } from "../../src/services/FeedApi.ts"
import { defaultBaseUrl, FeedOrigin } from "./config.ts"
import { layerFeedEventsSse, RefreshAll } from "./sse.ts"

export const SharedQueriesLayer = Layer.mergeAll(
  GetAuthors.layer,
  GetNotifications.layer,
  GetAgents.layer,
  GetRoutingConfig.layer,
  GetFeed.layer,
  GetThread.layer,
  GetProfile.layer,
  GetWalkthroughs.layer,
  MarkWalkthroughSeen.layer,
  GetTodos.layer,
  GetPool.layer,
  GetSaved.layer,
  PinPost.layer,
  GetModels.layer,
  GetMemory.layer,
  GetAgentNotes.layer,
  GetSessions.layer,
  GetRoutines.layer,
  GetReels.layer,
  MarkReelSeen.layer,
  RefreshAll.layer,
)

export const makeAppServices = (baseUrl: string = defaultBaseUrl()) =>
  SharedQueriesLayer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        FeedApi.layerHttpAt(baseUrl),
        layerFeedEventsSse(baseUrl).pipe(Layer.provide(NativeHttpClient.layer)),
        FeedOrigin.layer(baseUrl),
      ),
    ),
  )
