import { ReplyBlock } from "./blocks.ts";
import { Media } from "./media.ts";
import { Target } from "./controls.ts";
import { Schema } from "effect";

export const Activity = Schema.Struct({
  status: Schema.Literals(["Queued", "Working", "Needs you", "Failed", "Completed", "Paused", "Stopped", "Updated", "Post"]),
  owner: Schema.NullOr(Schema.String),
  completion: Schema.optionalKey(Schema.Struct({
    outcome: Schema.String, checks: Schema.String, review: Schema.String, files: Schema.NullOr(Schema.Number),
  })),
  controls: Schema.optionalKey(Schema.Array(Target)),
  minutesLeft: Schema.optionalKey(Schema.Number),
  stalled: Schema.optionalKey(Schema.Boolean),
  running: Schema.optionalKey(Schema.Boolean),
  request: Schema.optionalKey(Schema.String),
  following: Schema.Boolean,
  count: Schema.Number,
  updatedAt: Schema.String,
  preview: Schema.NullOr(Schema.Struct({ choices: Schema.optionalKey(Schema.Array(Schema.String)), blocks: Schema.optionalKey(Schema.Array(ReplyBlock)), diagramSvg: Schema.optionalKey(Schema.String), media: Schema.optionalKey(Schema.Array(Media)), id: Schema.String, handle: Schema.String, body: Schema.String })),
  workers: Schema.Array(Schema.Struct({
    kind: Schema.optionalKey(Schema.String), model: Schema.optionalKey(Schema.String),
    entry: Schema.optionalKey(Schema.String), assignment: Schema.optionalKey(Schema.String),
    id: Schema.String, lane: Schema.String, owner: Schema.String,
    status: Schema.Literals(["running", "done", "failed", "timeout", "refused", "stopped"]),
  })),
  steps: Schema.Array(Schema.Struct({ index: Schema.Number, handle: Schema.String, status: Schema.String })),
});
export type Activity = typeof Activity.Type;

export const needsMe = (a: Activity) => a.status === "Needs you" || a.status === "Failed";

export const Answer = Schema.Struct({
  scope: Schema.String,
  todoIds: Schema.optionalKey(Schema.Array(Schema.String)),
  summary: Schema.optionalKey(Schema.Struct({ text: Schema.String, sources: Schema.Array(Schema.Number) })),
  matches: Schema.Array(Schema.Struct({
    rootId: Schema.String, title: Schema.String, id: Schema.String, handle: Schema.String,
    excerpt: Schema.String, date: Schema.String, final: Schema.Boolean,
  })),
});
export type Answer = typeof Answer.Type;
