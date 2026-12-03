import { Component } from "@effect/ui";
import { Case } from "@effect/ui/testing";
import { Layer } from "effect";

import { defaultSeed, fixtureLayer, human } from "../fixtures/feed.ts";
import { GetAuthors } from "../queries/GetAuthors.ts";
import { AgentsPanel } from "./AgentsPanel.ts";

const withAuthors = (layer: ReturnType<typeof fixtureLayer>) => AgentsPanel.pipe(Component.provide(GetAuthors.layer.pipe(Layer.provide(layer))));

export const AgentsPanelCases = Case.make(withAuthors(fixtureLayer()), { agents: {} });
export const AgentsPanelEmptyCases = Case.make(withAuthors(fixtureLayer({ ...defaultSeed, authors: [human] })), { empty: {} });
export const AgentsPanelLoadingCases = Case.make(withAuthors(fixtureLayer(defaultSeed, { hang: ["authors"] })), { loading: {} });
