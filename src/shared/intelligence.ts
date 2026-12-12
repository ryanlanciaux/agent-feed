import { Schema } from "effect";

export const capabilities = ["embeddings", "synthesis", "extraction", "summaries"] as const;
export type Capability = typeof capabilities[number];
export const weights = ["semantic", "keyword", "relationships", "recency", "projectRelevance"] as const;
export const defaultWeights = { semantic: 40, keyword: 20, relationships: 20, recency: 10, projectRelevance: 10 };
const Choice = Schema.Struct({ provider: Schema.String, model: Schema.String });
export const Preferences = Schema.Struct({
  intelligence: Schema.Struct({ embeddings: Choice, synthesis: Choice, extraction: Choice, summaries: Choice }),
  retrieval: Schema.Struct({
    semantic: Schema.Number, keyword: Schema.Number, relationships: Schema.Number,
    recency: Schema.Number, projectRelevance: Schema.Number,
  }),
});
export type Preferences = typeof Preferences.Type;
export const IntelligenceStatus = Schema.Struct({
  preferences: Preferences,
  providers: Schema.Array(Schema.Struct({
    name: Schema.String, type: Schema.String, remote: Schema.Boolean,
    capabilities: Schema.Array(Schema.String), authenticated: Schema.Boolean,
  })),
  index: Schema.Struct({
    dimensions: Schema.Number, indexed: Schema.Number, pending: Schema.Number, error: Schema.String,
  }),
  background: Schema.Struct({ pending: Schema.Number, error: Schema.String }),
  notice: Schema.String,
});
export type IntelligenceStatus = typeof IntelligenceStatus.Type;
