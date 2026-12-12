import { Schema } from "effect";

export const MediaKind = Schema.Literals(["reel", "video", "image"]);
export const Media = Schema.Struct({
  id: Schema.String,
  kind: MediaKind,
  url: Schema.String,
  caption: Schema.String,
  width: Schema.NullOr(Schema.Number),
  height: Schema.NullOr(Schema.Number),
  durationMs: Schema.NullOr(Schema.Number),
  cardId: Schema.NullOr(Schema.String),
  cardUrl: Schema.NullOr(Schema.String),
});
export type Media = typeof Media.Type;
