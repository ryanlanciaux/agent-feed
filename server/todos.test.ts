import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { USER_HANDLE } from "../src/shared/api.ts";
import type { TodoPatch } from "../src/shared/todos.ts";
import { FeedDb, HttpError } from "./db.ts";
import { TodoStore } from "./todos.ts";

function setup(t: TestContext) {
  const feed = new FeedDb(":memory:");
  t.after(() => feed.close());
  const postId = feed.createPost({ body: "Plan" }).post.id;
  return { db: feed.db, store: new TodoStore(feed.db), postId };
}

const http = (status: number) => (e: unknown) => e instanceof HttpError && e.status === status;

test("empty personal list, pinned order and complete version history survive reopening the store", t => {
  const { db, store, postId } = setup(t);
  const first = store.create(postId, USER_HANDLE, " Plan ", []);
  assert.deepEqual(first.items, []);
  assert.equal(first.title, "Plan");
  const added = store.patch(first.id, { revision: 1, action: "add", text: " Draft " }, USER_HANDLE);
  assert.equal(added.items[0].text, "Draft");
  assert.equal(added.items[0].status, "open");
  const renamed = store.patch(first.id, { revision: 2, action: "rename", text: "Release" }, USER_HANDLE);
  const pinned = store.patch(first.id, { revision: 3, action: "pin", pinned: true }, USER_HANDLE);
  const removed = store.patch(first.id, { revision: 4, action: "remove", itemId: added.items[0].id }, USER_HANDLE);
  assert.deepEqual(removed.items, []);
  const other = store.create(postId, "scout", "Other", ["Check"]);
  const reopened = new TodoStore(db);
  assert.deepEqual(reopened.list(), [removed, other]);
  assert.deepEqual(reopened.history(first.id), [removed, pinned, renamed, added, first]);
  assert.deepEqual(reopened.get(first.id), removed);
});

test("only user and owner manage lists, assignees edit their own tasks, silent workers cannot write", t => {
  const { store, postId } = setup(t);
  assert.throws(() => store.create(postId, "scout~123", "Plan", []), http(403));
  const { id, items } = store.create(postId, "scout", "Plan", ["First", "Second"]);
  const itemId = items[0].id;
  const assigned = store.patch(id, { revision: 1, action: "edit", itemId, assignee: "writer" }, "scout");
  const edit = { revision: 2, action: "edit", itemId, status: "doing" } as const;
  for (const actor of ["other", "scout~123"]) assert.throws(() => store.patch(id, edit, actor), http(403));
  const denied: TodoPatch[] = [
    { ...edit, itemId: items[1].id, assignee: "writer" },
    { ...edit, assignee: "other" },
    { revision: 2, action: "remove", itemId },
    { revision: 2, action: "pin", pinned: true },
    { revision: 2, action: "add", text: "Third" },
    { revision: 2, action: "rename", text: "Other" },
  ];
  for (const patch of denied) assert.throws(() => store.patch(id, patch, "writer"), http(403));
  assert.deepEqual(store.get(id), assigned);
  const changed = store.patch(id, { ...edit, text: "Revised" }, "writer");
  assert.equal(changed.items[0].status, "doing");
  assert.equal(changed.items[0].text, "Revised");
  assert.deepEqual(changed.items[1], items[1]);
  const done = store.patch(id, { ...edit, revision: 3, status: "done", assignee: "" }, USER_HANDLE);
  assert.equal(done.items[0].assignee, "");
  assert.throws(() => store.patch(id, { ...edit, revision: 4 }, "writer"), http(403));
});

test("stale writes cannot overwrite a competing revision even after the initial read", t => {
  const { store, db, postId } = setup(t);
  const first = store.create(postId, USER_HANDLE, "Plan", []);
  const competitor = new TodoStore(db);
  const pin = { revision: 1, action: "pin", pinned: true } as const;
  const read = t.mock.method(store, "get", () => {
    competitor.patch(first.id, pin, USER_HANDLE);
    return first;
  });
  assert.throws(() => store.patch(first.id, { revision: 1, action: "rename", text: "Lost" }, USER_HANDLE), http(409));
  read.mock.restore();
  assert.throws(() => store.patch(first.id, pin, USER_HANDLE), http(409));
  const current = store.get(first.id);
  assert.equal(current.pinned, true);
  assert.equal(current.title, first.title);
  assert.deepEqual(store.history(first.id), [current, first]);
});

test("failed history inserts roll back create and patch without disturbing the caller's transaction", t => {
  const { store, db, postId } = setup(t);
  db.exec("BEGIN");
  const first = store.create(postId, USER_HANDLE, "Keep", []);
  db.exec(`CREATE TEMP TRIGGER fail_history AFTER INSERT ON todo_history
    BEGIN SELECT RAISE(FAIL, 'history failure'); END`);
  assert.throws(() => store.create(postId, USER_HANDLE, "Discard", []), /history failure/);
  assert.throws(() => store.patch(first.id, { revision: 1, action: "pin", pinned: true }, USER_HANDLE), /history failure/);
  db.exec("DROP TRIGGER fail_history; COMMIT");
  assert.deepEqual(store.list(), [first]);
  assert.deepEqual(store.history(first.id), [first]);
  db.exec("BEGIN");
  store.patch(first.id, { revision: 1, action: "pin", pinned: true }, USER_HANDLE);
  db.exec("ROLLBACK");
  assert.deepEqual(store.get(first.id), first);
  assert.deepEqual(store.history(first.id), [first]);
});

test("missing references, malformed patches and excessive content leave no revisions", t => {
  const { store, postId } = setup(t);
  assert.throws(() => store.create("missing", USER_HANDLE, "Plan", []), http(404));
  assert.throws(() => store.get("missing"), http(404));
  assert.throws(() => store.history("missing"), http(404));
  for (const title of [" ", "x".repeat(201)]) assert.throws(() => store.create(postId, USER_HANDLE, title, []), http(400));
  for (const items of [[" "], ["x".repeat(2001)], Array(201).fill("task")]) {
    assert.throws(() => store.create(postId, USER_HANDLE, "Plan", items), http(400));
  }
  const first = store.create(postId, USER_HANDLE, "Plan", Array(200).fill("task"));
  const itemId = first.items[0].id;
  for (const patch of [
    { action: "add", text: "Overflow" }, { action: "rename", text: " " }, { action: "pin" },
    { action: "remove" }, { action: "edit", itemId }, { action: "edit", itemId, status: "invalid" },
    { action: "edit", itemId, assignee: "bad handle" }, { action: "pin", pinned: true, revision: 1.5 },
    { action: "edit", itemId, text: "x".repeat(2001) }, { action: "pin", pinned: true, text: "ignored" },
  ]) assert.throws(() => store.patch(first.id, { revision: 1, ...patch } as TodoPatch, USER_HANDLE), http(400));
  assert.throws(() => store.patch(first.id, { revision: 1, action: "remove", itemId: "missing" }, USER_HANDLE), http(404));
  assert.deepEqual(store.history(first.id), [first]);
});
