import { Schema } from "effect";

export const WalkthroughList = Schema.Array(Schema.Struct({
  postId: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  steps: Schema.Number,
  seen: Schema.Boolean,
  createdAt: Schema.String,
}));

export const ExplainerKind = Schema.Literals(["architecture", "walkthrough", "diff", "investigation", "plan"]);
export type ExplainerKind = typeof ExplainerKind.Type;

export const ExplainerStepStatus = Schema.Literals(["done", "changed", "added", "note"]);
export type ExplainerStepStatus = typeof ExplainerStepStatus.Type;

export const ExplainerStep = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1)),
  detail: Schema.String,
  svg: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500000))),
  status: Schema.optionalKey(ExplainerStepStatus),
});
export type ExplainerStep = typeof ExplainerStep.Type;

export const ExplainerSection = Schema.Struct({
  heading: Schema.String.check(Schema.isMinLength(1)),
  body: Schema.String,
  code: Schema.optionalKey(Schema.String),
  language: Schema.optionalKey(Schema.String),
  files: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type ExplainerSection = typeof ExplainerSection.Type;

export const ExplainerStats = Schema.Struct({
  filesChanged: Schema.optionalKey(Schema.Number),
  additions: Schema.optionalKey(Schema.Number),
  deletions: Schema.optionalKey(Schema.Number),
  testsPassed: Schema.optionalKey(Schema.String),
});
export type ExplainerStats = typeof ExplainerStats.Type;

export const Explainer = Schema.Struct({
  id: Schema.String,
  postId: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  kind: ExplainerKind,
  sections: Schema.Array(ExplainerSection),
  steps: Schema.optionalKey(Schema.Array(ExplainerStep)),
  stats: Schema.optionalKey(ExplainerStats),
  diagram: Schema.optionalKey(Schema.String),
  createdAt: Schema.String,
});
export type Explainer = typeof Explainer.Type;

export const CreateExplainerRequest = Schema.Struct({
  parentId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  postId: Schema.optionalKey(Schema.String),
  as: Schema.optionalKey(Schema.String),
  final: Schema.optionalKey(Schema.Boolean),
  body: Schema.optionalKey(Schema.String),
  title: Schema.String.check(Schema.isMinLength(1)).check(Schema.isMaxLength(200)),
  summary: Schema.String.check(Schema.isMinLength(1)).check(Schema.isMaxLength(4000)),
  kind: Schema.optionalKey(ExplainerKind),
  sections: Schema.optionalKey(Schema.Array(ExplainerSection)),
  steps: Schema.optionalKey(Schema.Array(ExplainerStep)),
  stats: Schema.optionalKey(ExplainerStats),
  diagram: Schema.optionalKey(Schema.String),
});
export type CreateExplainerRequest = typeof CreateExplainerRequest.Type;
