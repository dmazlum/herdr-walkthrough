// Shared comments: one atomic JSON file per comment under
// <data>/comments/<docId>/<commentId>.json. Comments belong to a document, not
// to a client; creating one always allocates a new id (never replaces a comment
// at the same spot), and editing rewrites the one file. Corrupt files are
// ignored rather than crashing a reader.

import { validStateId, paths, readJson, writeJson } from "./runtime.js";

let sequence = 0;

function nextId(runtime) {
  sequence += 1;
  const random = Math.random().toString(36).slice(2, 10);
  return `c-${Math.floor(runtime.now()).toString(36)}-${sequence.toString(36)}-${random}`;
}

function commentDir(runtime, docId) {
  if (!validStateId(docId)) throw new Error("invalid document id");
  return `${paths(runtime).comments}/${docId}`;
}

function commentPath(runtime, docId, id) {
  if (!validStateId(id)) throw new Error("invalid comment id");
  return `${commentDir(runtime, docId)}/${id}.json`;
}

function normalizeComment(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (!validStateId(value.id)) return null;
  if (typeof value.text !== "string") return null;
  return value;
}

/** Every readable comment on a document, oldest first (ties by id). */
export async function listComments(runtime, docId) {
  const names = (await runtime.readdir(commentDir(runtime, docId))) ?? [];
  const comments = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const comment = normalizeComment(await readJson(runtime, `${commentDir(runtime, docId)}/${name}`));
    if (comment) comments.push(comment);
  }
  comments.sort((a, b) => {
    const at = typeof a.createdAt === "number" ? a.createdAt : 0;
    const bt = typeof b.createdAt === "number" ? b.createdAt : 0;
    return at - bt || String(a.id).localeCompare(String(b.id));
  });
  return comments;
}

/** Add a new comment to a document; always allocates a fresh id. */
export async function createComment(runtime, docId, { sk, scope, path, line, kind, text, author } = {}) {
  const now = runtime.now();
  const comment = {
    id: nextId(runtime),
    sk: sk ?? null,
    scope: scope ?? null,
    path: path ?? "",
    line: line ?? null,
    kind: kind ?? "",
    text: text ?? "",
    author: author ?? null,
    createdAt: now,
    updatedAt: now,
  };
  await writeJson(runtime, commentPath(runtime, docId, comment.id), comment);
  return comment;
}

/** Replace a comment's text, preserving id, createdAt, author and spot. */
export async function editComment(runtime, docId, id, text) {
  const path = commentPath(runtime, docId, id);
  const existing = normalizeComment(await readJson(runtime, path));
  if (!existing) return null;
  const previous = typeof existing.updatedAt === "number" ? existing.updatedAt : 0;
  const updated = {
    ...existing,
    id: existing.id,
    text,
    updatedAt: Math.max(runtime.now(), previous + 1),
  };
  await writeJson(runtime, path, updated);
  return updated;
}

/** Remove one comment file; false when it did not exist. */
export async function deleteComment(runtime, docId, id) {
  const path = commentPath(runtime, docId, id);
  if (!(await runtime.stat(path))) return false;
  await runtime.remove(path);
  return true;
}

/** Remove every comment belonging to a document (used when it is evicted). */
export async function deleteComments(runtime, docId) {
  const dir = commentDir(runtime, docId);
  if (!(await runtime.stat(dir))) return;
  await runtime.remove(dir);
}
