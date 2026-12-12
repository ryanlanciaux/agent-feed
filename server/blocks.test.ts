import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { FeedClient } from "../dispatcher/client.ts";
import { createFeedApp } from "./app.ts";
import { USER_HANDLE } from "../src/shared/api.ts";
import { recallIntent } from "../src/shared/controls.ts";
import { personalList } from "../src/shared/blocks.ts";

async function fixture(dir: string) {
  const app = createFeedApp({ dbPath: join(dir, "feed.db"), memoryJobs: false, agentsPath: join(process.cwd(),"agents.example.json") });
  await new Promise<void>(resolve => app.server.listen(0, "127.0.0.1", resolve));
  const client = new FeedClient("http://127.0.0.1:" + (app.server.address() as AddressInfo).port);
  return { app, client };
}

test("live lists survive restart, recall, re-embedding, and explicit handoff", async t => {
  const dir = mkdtempSync(join(tmpdir(), "blocks-"));
  let { app, client } = await fixture(dir);
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  assert.equal(personalList("Build a todo list editor"), undefined);
  const post = await client.createPost("Here’s my todolist for today: Fix login, check syncing, and review drafts");
  assert.equal(post.blocks?.[0]?.type, "todo");
  const list = (await client.todos())[0]!;
  assert.equal(list.owner, USER_HANDLE);
  assert.deepEqual(list.items.map(i=>i.text), ["Fix login","check syncing","review drafts"]);
  const itemId = list.items[0]!.id;
  const assigned = await client.patchTodo(list.id, { revision: 1, action: "edit", itemId, assignee: "coder" }, USER_HANDLE);
  assert.equal((await client.thread(post.id)).node.replies.length, 0);
  const send = () => fetch(client.base + "/api/todos/" + list.id + "/send", {
    method: "POST", headers: { "content-type":"application/json" }, body: JSON.stringify({ revision: assigned.revision, itemId }),
  });
  assert.equal((await send()).status, 201);
  assert.equal((await send()).status, 409);
  const sent = (await client.thread(post.id)).node.replies;
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.post.body, /^\/handoff @coder /);
  const updated = await client.patchTodo(list.id, { revision: 3, action: "edit", status: "done", itemId }, "coder");
  const reply = await client.createPost("Progress", { as: "coder", parentId: post.id }, [], [
    { type: "markdown", text: "Summary" }, { type: "todo", id: list.id },
    { type: "diff", sections: [{ heading: "Auth", body: "Use the shared service", code: "-old\n+new" }] },
  ]);
  await app.close();
  ({ app, client } = await fixture(dir));
  assert.deepEqual(await client.todo(list.id), updated);
  const thread = await client.thread(reply.id);
  assert.deepEqual(thread.node.post.blocks?.map(b=>b.type),["markdown","todo","diff"]);
  const q = "What's left on my todo list?";
  assert.ok(recallIntent(q));
  const answer = await (await fetch(client.base + "/api/ask?q=" + encodeURIComponent(q))).json();
  assert.deepEqual(answer.todoIds, [list.id]);
  assert.equal(answer.matches[0].excerpt, "check syncing, review drafts");
  const failed = client.createPost("Rollback", { as:"coder" }, [], [
    { type:"todo", title:"Not saved", items:[] }, { type:"todo", id:"missing" },
  ]);
  await assert.rejects(failed, /404/);
  assert.equal((await client.todos()).length, 1);
  assert.ok(!(await client.feed()).some(p => p.body === "Rollback"));
});

test("question choices stay actionable until answered and viewed artifacts stay chronological", async t => {
  const dir = mkdtempSync(join(tmpdir(),"choices-"));
  const { app, client } = await fixture(dir);
  t.after(async () => { await app.close(); rmSync(dir,{recursive:true}); });
  const root = await client.createPost("Review the form");
  const parent = { as:"coder", parentId:root.id };
  const { post, explainer } = await client.createExplainer({ ...parent, final:true, kind:"walkthrough",
    title:"Flow", summary:"Summary", steps:[{ title:"Start", detail:"First", svg:"<svg/>" }] });
  const home = async () => (await fetch(client.base + "/api/activity")).json();
  const before = await home();
  await fetch(client.base + "/api/walkthroughs/" + explainer.id + "/seen", {method:"POST"});
  assert.deepEqual(await home(),before);
  const choices = ["Phone first","Desktop first"];
  await assert.rejects(client.createPost("Without ask", { ...parent, choices }),/400/);
  const question = await client.createPost("Which layout?", { ...parent,attention:"ask",choices });
  const rows = await home();
  assert.equal(rows[0].activity.status,"Needs you");
  assert.deepEqual(rows[0].activity.preview.choices,choices);
  assert.equal(rows[1].post.id,post.id);
  assert.ok(rows[1].post.explainer.steps[0].svg);
  await client.createPost("Phone first, with the compact header.", {parentId:question.id});
  assert.ok(!(await home()).some((r:{activity:{status:string}})=>r.activity.status==="Needs you"));
  const result = await fetch(client.base + "/api/saved/" + post.id, {method:"PUT", body:JSON.stringify({pinned:true})});
  assert.equal(result.status,200);
  assert.equal((await (await fetch(client.base + "/api/saved")).json())[0].pinned,true);
});
