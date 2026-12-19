import "@effect/ui-native/networking"
import { RouterStack } from "@effect/ui"
import * as NativeApp from "@effect/ui-native/NativeApp"
import * as NativeRouter from "@effect/ui-native/NativeRouter"
import { AppState } from "@effect/ui-native/kit"
import { Layer } from "effect"

import { AppRoute } from "../src/routes.ts"
import { App } from "./App.ts"
import { makeAppServices } from "./services/layers.ts"

const RootLayer = Layer.mergeAll(
  NativeRouter.layer({ routes: AppRoute, prefixes: ["agentfeed://"] }),
  AppState.layerVisibility,
  makeAppServices(),
)

NativeApp.register(NativeApp.mount(App, RouterStack.props(AppRoute)).pipe(Layer.provide(RootLayer)))
