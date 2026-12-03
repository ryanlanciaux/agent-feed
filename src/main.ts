import "./styles/globals.css";

import { Router } from "@effect/ui";
import { BrowserHost, BrowserRouter } from "@effect/ui/html";
import { Effect, Layer } from "effect";

import { App } from "./App.ts";
import { AppRoute } from "./routes.ts";

const container = document.getElementById("root");
if (container === null) throw new Error("index.html has no #root");

const main = BrowserHost.mount(App, Router.props(AppRoute), container);
Layer.launch(main.pipe(Layer.provide(BrowserRouter.layer({ routes: AppRoute })))).pipe(Effect.runFork);
