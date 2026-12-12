import { Query } from "@effect/ui";
import { Effect, Schema } from "effect";
import { FeedError } from "../domain/Feed.ts";
import { TodoList } from "../shared/todos.ts";
import { FeedApi } from "../services/FeedApi.ts";
import { FeedEvents } from "../services/FeedEvents.ts";
import { follow } from "./follow.ts";

export class GetTodos extends Query.StreamService<GetTodos>()("feed/GetTodos", {
  success: Schema.Array(TodoList), error: FeedError,
}) {
  static readonly layer = this.toLayer(Effect.gen(function* () {
    const api = yield* FeedApi;
    const events = yield* FeedEvents;
    return () => follow(events, api.todos, state => state, ["post.created", "todos.updated"]);
  }));
}
