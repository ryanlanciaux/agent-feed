import { Schema } from "effect";
import { PoolEntry, PoolConfig } from "./agents.ts";

export const PoolStatus = Schema.Struct({
  dispatcher: Schema.optionalKey(Schema.Literals(["online", "dry", "connecting", "offline"])),
  primary: Schema.Struct({ kind: Schema.String, model: Schema.String }),
  pool: PoolConfig,
  entries: Schema.Array(Schema.Struct({ ...PoolEntry.fields, busy: Schema.Number, available: Schema.Number })),
  running: Schema.Number,
  slots: Schema.Number,
  jobs: Schema.Array(Schema.Struct({
    id: Schema.String, parentId: Schema.String, assignment: Schema.String,
    model: Schema.String, kind: Schema.String, entry: Schema.String, status: Schema.String,
  })),
});
export type PoolStatus = typeof PoolStatus.Type;
