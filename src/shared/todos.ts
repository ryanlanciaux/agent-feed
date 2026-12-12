import { Schema } from "effect";

const Status = Schema.Literals(["open", "doing", "done"]);
export const TodoList = Schema.Struct({
  id: Schema.String, title: Schema.String, owner: Schema.String, postId: Schema.String,
  revision: Schema.Number, updatedAt: Schema.String, pinned: Schema.Boolean,
  items: Schema.Array(Schema.Struct({
    id: Schema.String, text: Schema.String, status: Status, assignee: Schema.String, updatedAt: Schema.String,
  })),
});
export type TodoList = typeof TodoList.Type;
export const TodoPatch = Schema.Struct({
  revision: Schema.Number, action: Schema.Literals(["add", "edit", "remove", "pin", "rename"]),
  itemId: Schema.optionalKey(Schema.String), text: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Status), assignee: Schema.optionalKey(Schema.String), pinned: Schema.optionalKey(Schema.Boolean),
});
export type TodoPatch = typeof TodoPatch.Type;
