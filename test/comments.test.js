import assert from "node:assert/strict";
import { test } from "node:test";
import { paths } from "../packages/core/src/runtime.js";
import { initState } from "../packages/core/src/state.js";
import {
  listComments,
  createComment,
  editComment,
  deleteComment,
  deleteComments,
} from "../packages/core/src/comment-store.js";
import { makeTempRuntime } from "./helpers/temp-runtime.js";

const spot = (line, text) => ({
  sk: "uncommitted",
  scope: "working",
  path: "a.txt",
  line,
  kind: "+",
  text,
  author: "herdr",
});

test("concurrent createComment calls create distinct files and documents stay isolated", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  const created = await Promise.all(
    Array.from({ length: 10 }, (_, i) => createComment(runtime, "doc-1", spot(i + 1, `note ${i}`))),
  );
  assert.equal(new Set(created.map((c) => c.id)).size, 10, "every comment has its own id");
  const listed = await listComments(runtime, "doc-1");
  assert.equal(listed.length, 10);
  assert.deepEqual(new Set(listed.map((c) => c.text)), new Set(Array.from({ length: 10 }, (_, i) => `note ${i}`)));
  const files = await runtime.readdir(`${paths(runtime).comments}/doc-1`);
  assert.equal(files.length, 10);
  for (const comment of created) {
    assert.equal(files.includes(`${comment.id}.json`), true);
    assert.deepEqual(Object.keys(comment).sort(), [
      "author", "createdAt", "id", "kind", "line", "path", "scope", "sk", "text", "updatedAt",
    ]);
  }

  await createComment(runtime, "doc-2", spot(1, "other doc"));
  assert.equal((await listComments(runtime, "doc-1")).length, 10);
  assert.equal((await listComments(runtime, "doc-2")).length, 1);
  assert.equal((await listComments(runtime, "missing")).length, 0);
});

test("creating a comment at the same spot always adds a new comment", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  const first = await createComment(runtime, "doc-1", spot(3, "first"));
  const second = await createComment(runtime, "doc-1", spot(3, "second"));
  assert.notEqual(first.id, second.id);
  assert.equal((await listComments(runtime, "doc-1")).length, 2);
});

test("editComment updates text and updatedAt while preserving identity fields", async (t) => {
  const { runtime, clock, cleanup } = await makeTempRuntime({ now: 1_000_000 });
  t.after(cleanup);
  await initState(runtime);
  const created = await createComment(runtime, "doc-1", spot(2, "before"));
  assert.equal(created.createdAt, created.updatedAt);
  clock.advance(500);
  const edited = await editComment(runtime, "doc-1", created.id, "after");
  assert.equal(edited.id, created.id);
  assert.equal(edited.createdAt, created.createdAt);
  assert.equal(edited.author, created.author);
  assert.equal(edited.text, "after");
  assert.ok(edited.updatedAt > created.updatedAt, "updatedAt moves forward");
  assert.equal(edited.updatedAt, created.createdAt + 500);
  const listed = await listComments(runtime, "doc-1");
  assert.equal(listed.length, 1);
  assert.deepEqual(listed[0], edited);
  assert.equal(await editComment(runtime, "doc-1", "missing", "x"), null);
});

test("deleteComment removes the file and reports missing ids as false", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  const comment = await createComment(runtime, "doc-1", spot(1, "bye"));
  assert.equal(await deleteComment(runtime, "doc-1", comment.id), true);
  assert.equal(await runtime.stat(`${paths(runtime).comments}/doc-1/${comment.id}.json`), null);
  assert.equal((await listComments(runtime, "doc-1")).length, 0);
  assert.equal(await deleteComment(runtime, "doc-1", comment.id), false);
  assert.equal(await deleteComment(runtime, "doc-1", "never-existed"), false);
});

test("listComments ignores corrupt comment files", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  const good = await createComment(runtime, "doc-1", spot(1, "good"));
  await runtime.writeFile(`${paths(runtime).comments}/doc-1/broken.json`, "{");
  await runtime.writeFile(`${paths(runtime).comments}/doc-1/notes.txt`, "not a comment");
  const listed = await listComments(runtime, "doc-1");
  assert.equal(listed.length, 1);
  assert.deepEqual(listed[0], good);
});

test("deleteComments removes the document's whole comments directory", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  await createComment(runtime, "doc-1", spot(1, "one"));
  await createComment(runtime, "doc-1", spot(2, "two"));
  await createComment(runtime, "doc-2", spot(1, "kept"));
  await deleteComments(runtime, "doc-1");
  assert.equal(await runtime.stat(`${paths(runtime).comments}/doc-1`), null);
  assert.equal((await listComments(runtime, "doc-1")).length, 0);
  assert.equal((await listComments(runtime, "doc-2")).length, 1);
  await deleteComments(runtime, "missing");
});
