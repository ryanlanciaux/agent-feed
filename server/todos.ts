import type { DatabaseSync } from "node:sqlite";
import { Schema } from "effect";
import { USER_HANDLE } from "../src/shared/api.ts";
import { TodoList, TodoPatch } from "../src/shared/todos.ts";
import { HANDLE_RE, HttpError, newId } from "./db.ts";

const maxItems = 200;
const isPatch = Schema.is(TodoPatch);
const decodeList = Schema.decodeUnknownSync(TodoList);

function content(value: unknown, limit: number): string {
  if (typeof value !== "string" || value.length > limit || !value.trim()) {
    throw new HttpError(400, `Expected 1–${limit} characters of text`);
  }
  return value.trim();
}

function handle(value: string): string {
  if (typeof value === "string" && value.includes("~")) throw new HttpError(403, "Silent workers are read-only");
  if (typeof value !== "string" || !HANDLE_RE.test(value)) throw new HttpError(400, "Invalid handle");
  return value;
}

function snapshot(row: { [key: string]: unknown }): TodoList {
  return decodeList(JSON.parse(String(row.snapshot)));
}

function conflict(): never {
  throw new HttpError(409, "Todo list changed. Reload it and retry.");
}

const fields = {
  add: ["text", "status", "assignee"],
  edit: ["itemId", "text", "status", "assignee"],
  remove: ["itemId"],
  pin: ["pinned"],
  rename: ["text"],
};

function applyPatch(list: TodoList, patch: TodoPatch, actor: string): TodoList {
  const { action, itemId, text, status, assignee, pinned } = patch;
  const manager = actor === USER_HANDLE || actor === list.owner;
  if (!manager && action !== "edit") throw new HttpError(403, "Only the list owner or user can manage this list");
  for (const key of Object.keys(patch)) {
    if (key !== "action" && key !== "revision" && !fields[action].includes(key)) {
      throw new HttpError(400, `Unexpected field for ${action}: ${key}`);
    }
  }
  const updatedAt = new Date().toISOString();
  const next = { ...list, revision: list.revision + 1, updatedAt };
  switch (action) {
    case "rename":
      return { ...next, title: content(text, 200) };
    case "pin":
      if (pinned === undefined) throw new HttpError(400, "Missing pinned flag");
      return { ...next, pinned };
    case "add": {
      if (list.items.length >= maxItems) throw new HttpError(400, "Too many todo items");
      const item = { id: newId(), text: content(text, 2000), status: status ?? "open",
        assignee: assignee ? handle(assignee) : "", updatedAt };
      return { ...next, items: [...list.items, item] };
    }
    case "remove":
    case "edit": {
      if (!itemId || itemId.length > 128) throw new HttpError(400, "Invalid item ID");
      const item = list.items.find(i => i.id === itemId);
      if (!item) throw new HttpError(404, "Todo item not found");
      if (!manager && (item.assignee !== actor || (assignee !== undefined && assignee !== actor))) {
        throw new HttpError(403, "Agents can only edit their assigned tasks");
      }
      if (action === "remove") return { ...next, items: list.items.filter(i => i !== item) };
      if (text === undefined && status === undefined && assignee === undefined) throw new HttpError(400, "Empty edit");
      const edited = { ...item, updatedAt, text: text === undefined ? item.text : content(text, 2000),
        status: status ?? item.status, assignee: assignee ? handle(assignee) : assignee ?? item.assignee };
      return { ...next, items: list.items.map(i => i === item ? edited : i) };
    }
  }
}

export class TodoStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS todo_lists (
        id TEXT PRIMARY KEY,
        post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL,
        snapshot TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS todo_history (
        list_id TEXT NOT NULL REFERENCES todo_lists(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL,
        snapshot TEXT NOT NULL,
        PRIMARY KEY(list_id, revision)
      );
    `);
  }

  create(postId: string, owner: string, title: string, items: readonly string[]): TodoList {
    handle(owner);
    if (!Array.isArray(items) || items.length > maxItems) throw new HttpError(400, "Invalid todo item count");
    if (typeof postId !== "string" || !postId || postId.length > 128) throw new HttpError(400, "Invalid post ID");
    const updatedAt = new Date().toISOString();
    return this.save({
      id: newId(), postId, owner, title: content(title, 200), revision: 1, pinned: false, updatedAt,
      items: Array.from(items, text => ({ id: newId(), text: content(text, 2000), status: "open", assignee: "", updatedAt })),
    });
  }

  list(): TodoList[] {
    return this.db.prepare(`SELECT snapshot FROM todo_lists
      ORDER BY json_extract(snapshot,'$.pinned') DESC, json_extract(snapshot,'$.updatedAt') DESC, id DESC`).all().map(snapshot);
  }

  get(id: string): TodoList {
    const row = this.db.prepare("SELECT snapshot FROM todo_lists WHERE id=?").get(id);
    if (!row) throw new HttpError(404, "Todo list not found");
    return snapshot(row);
  }

  history(id: string): TodoList[] {
    const rows = this.db.prepare("SELECT snapshot FROM todo_history WHERE list_id=? ORDER BY revision DESC").all(id);
    if (!rows.length) throw new HttpError(404, "Todo list not found");
    return rows.map(snapshot);
  }

  patch(id: string, patch: TodoPatch, actor: string): TodoList {
    handle(actor);
    if (!isPatch(patch) || !Number.isSafeInteger(patch.revision) || patch.revision < 1) {
      throw new HttpError(400, "Invalid todo patch");
    }
    const list = this.get(id);
    if (patch.revision !== list.revision) conflict();
    return this.save(applyPatch(list, patch, actor));
  }

  private save(list: TodoList): TodoList {
    const { id, revision, postId } = list;
    const json = JSON.stringify(list);
    this.db.exec("SAVEPOINT todo_write");
    try {
      if (revision === 1) {
        const result = this.db.prepare(`INSERT INTO todo_lists(id,post_id,revision,snapshot)
          SELECT ?,id,1,? FROM posts WHERE id=?`).run(id, json, postId);
        if (!result.changes) throw new HttpError(404, "Post not found");
      } else {
        // Another connection may have advanced the list since get().
        const result = this.db.prepare("UPDATE todo_lists SET revision=?,snapshot=? WHERE id=? AND revision=?")
          .run(revision, json, id, revision - 1);
        if (!result.changes) conflict();
      }
      this.db.prepare("INSERT INTO todo_history(list_id,revision,snapshot) VALUES(?,?,?)").run(id, revision, json);
      this.db.exec("RELEASE todo_write");
      return list;
    } catch (error) {
      this.db.exec("ROLLBACK TO todo_write; RELEASE todo_write");
      throw error;
    }
  }
}
