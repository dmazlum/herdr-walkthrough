// The portable `walkthrough/v1` document: a self-contained walkthrough of one
// diff, with the diff snapshot embedded so it can be rendered without the
// repository. Builders emit only the current format; the parser rejects future
// major versions and validation reports every broken invariant at once.

import { validStateId } from "./runtime.js";
import { numberLines } from "./hunks.js";
import { NOTE_KINDS, WEIGHTS, COVERAGE, PROMPT_VERSION } from "./walkthrough.js";
import { CONTRACT_KINDS, COMPATIBILITY, OPERATIONS } from "./contracts.js";
import { COMPONENT_LABELS } from "./blueprint.js";
import { modelOf } from "./job.js";
import { taskKey } from "./task.js";

export const FORMAT = "walkthrough/v1";

export const REQUIRED_FIELDS = [
  "format", "id", "createdAt", "generator", "source", "task", "diff", "walkthrough", "before", "cost",
];

const GENERATOR_FIELDS = ["tool", "version", "backend", "model", "language", "promptVersion"];
const SOURCE_FIELDS = ["kind", "key", "label", "repoName", "base", "head"];
const TASK_FIELDS = ["from", "label", "short", "key"];
const LINE_KINDS = [" ", "+", "-", "meta"];

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isString = (value) => typeof value === "string";
const isNumber = (value) => typeof value === "number" && Number.isFinite(value);
const isCount = (value) => Number.isInteger(value) && value >= 0;

const cloneJson = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

// Absolute paths and home-directory paths must never travel in portable metadata.
// A Unix path is an embedded token starting with "/" (but not the "//" of a URL);
// Windows drive and UNC paths, home paths and file: URLs are rejected as well.
const UNIX_ABSOLUTE = /(^|[^A-Za-z0-9._/\\-])\/(?!\/)[^\s"'`<>()[\]{},;]/;
const WINDOWS_DRIVE = /(^|[^A-Za-z0-9_])[A-Za-z]:[\\/]/;
const WINDOWS_UNC = /(^|[^A-Za-z0-9_\\])\\\\[A-Za-z0-9._$-]+\\/;
const HOME_PATH = /(^|[^A-Za-z0-9._-])~[\\/]/;
const FILE_URL = /(^|[^A-Za-z0-9+.-])file:\/{2}/i;

function leaksPath(value) {
  if (typeof value !== "string") return false;
  return UNIX_ABSOLUTE.test(value)
    || WINDOWS_DRIVE.test(value)
    || WINDOWS_UNC.test(value)
    || HOME_PATH.test(value)
    || FILE_URL.test(value);
}

// A source label is free text (a PR title or commit subject may hold "/health" or
// "~/.config"), so only what names a home directory, a drive, a share or a file URL
// counts as a leak there. portableLabel() removes these at construction.
const LABEL_LEAKS = [
  /(^|[^A-Za-z0-9._/\\-])\/(?:Users|home)\/[^\s/"'`<>()[\]{},;]+/,
  /(^|[^A-Za-z0-9_])[A-Za-z]:[\\/](?:Users[\\/][^\s\\/]+[\\/]?)?/,
  /(^|[^A-Za-z0-9_\\])\\\\[A-Za-z0-9._$-]+\\/,
  /(^|[^A-Za-z0-9._-])~\\/,
  /(^|[^A-Za-z0-9+.-])file:\/{2}/i,
];

function leaksLabel(value) {
  return typeof value === "string" && LABEL_LEAKS.some((re) => re.test(value));
}

/**
 * A source label as a document may carry it: the repository's own path (`roots`)
 * and any home, drive, share or file-URL path are replaced by "…". Ordinary
 * path-like tokens such as "/health" are kept.
 */
export function portableLabel(text, roots = []) {
  let out = String(text ?? "");
  for (const root of roots) {
    const known = String(root ?? "").replace(/[\\/]+$/, "");
    if (known.length > 1) out = out.split(known).join("…");
  }
  for (const re of LABEL_LEAKS) {
    const global = new RegExp(re.source, re.flags.includes("i") ? "gi" : "g");
    out = out.replace(global, (match, lead = "") => `${lead}…`);
  }
  return out;
}

function pick(value, fields) {
  const out = {};
  if (!isObject(value)) return out;
  for (const field of fields) if (Object.hasOwn(value, field)) out[field] = value[field];
  return out;
}

function taskMetadata(task) {
  if (task === null || task === undefined) return null;
  if (!isObject(task)) return task;
  const meta = pick(task, TASK_FIELDS);
  if (meta.key === undefined) meta.key = taskKey(task);
  return meta;
}

/**
 * The diff snapshot stored in a document: files and hunks reduced to data,
 * with every line already numbered as `{ kind, number?, text }`.
 */
export function snapshotDiff(diff) {
  const files = (Array.isArray(diff?.files) ? diff.files : []).map((file) => ({
    path: file.path,
    oldPath: file.oldPath ?? null,
    status: file.status ?? "modified",
    scope: file.scope ?? "diff",
    binary: Boolean(file.binary),
    generated: Boolean(file.generated),
    ...(typeof file.unread === "string" ? { unread: file.unread } : {}),
    hunks: (Array.isArray(file.hunks) ? file.hunks : []).map((hunk) => ({
      id: hunk.id,
      header: hunk.header,
      context: hunk.context ?? "",
      oldStart: hunk.oldStart,
      oldLines: hunk.oldLines,
      newStart: hunk.newStart,
      newLines: hunk.newLines,
      added: hunk.added,
      deleted: hunk.deleted,
      lines: numberLines(hunk),
    })),
  }));
  const unread = (Array.isArray(diff?.unread) ? diff.unread : []).map((entry) => ({ path: entry.path, why: entry.why }));
  const generatedPaths = Array.isArray(diff?.generatedPaths)
    ? [...diff.generatedPaths]
    : files.filter((file) => file.generated).map((file) => file.path);
  const hunkCount = isCount(diff?.hunkCount) ? diff.hunkCount : files.reduce((n, file) => n + file.hunks.length, 0);
  const fileCount = isCount(diff?.fileCount) ? diff.fileCount : files.length;
  return { files, unread, generatedPaths, hunkCount, fileCount };
}

/** Build a fresh `walkthrough/v1` document, stripping task text/context and unknown metadata fields. */
export function buildDocument({
  id,
  createdAt = new Date().toISOString(),
  generator,
  source,
  task = null,
  diff,
  walkthrough,
  before = [],
  cost = null,
}) {
  const meta = pick(source, SOURCE_FIELDS);
  if (isString(meta.label)) meta.label = portableLabel(meta.label, [source?.top]);
  if (meta.base === undefined) meta.base = null;
  if (meta.head === undefined) meta.head = null;
  return {
    format: FORMAT,
    id,
    createdAt,
    generator: pick(generator, GENERATOR_FIELDS),
    source: meta,
    task: taskMetadata(task),
    diff: snapshotDiff(diff),
    walkthrough: cloneJson(walkthrough),
    before: Array.isArray(before) ? [...before] : before,
    cost,
  };
}

/** The exact JSON text stored for a document. */
export function serializeDocument(doc) {
  return JSON.stringify(doc);
}

/** JSON text → parsed document. Never throws; unknown versions ask the reader to update. */
export function parseDocument(text) {
  let value;
  try {
    value = JSON.parse(String(text));
  } catch (error) {
    return { ok: false, errors: [`Invalid JSON: ${error.message}`], doc: null };
  }
  if (!isObject(value)) {
    return { ok: false, errors: ["A walkthrough document must be a JSON object."], doc: null };
  }
  if (isString(value.format) && value.format.startsWith("walkthrough/") && value.format !== FORMAT) {
    return {
      ok: false,
      errors: [`Unsupported walkthrough format "${value.format}". This document was written by a newer client; update your client.`],
      doc: null,
    };
  }
  const { ok, errors } = validateDocument(value);
  return { ok, errors, doc: ok ? value : null };
}

/**
 * Check the document invariants: required fields, privacy rules, line shapes,
 * resolvable hunk references and one step per hunk. With `allowOutdated`, hunk
 * references may point at ids missing from the embedded snapshot (a legacy
 * entry shown over a newer diff).
 */
export function validateDocument(value, { allowOutdated = false } = {}) {
  const errors = [];
  const fail = (path, message) => errors.push(`${path}: ${message}`);

  if (!isObject(value)) {
    return { ok: false, errors: ["$: a document must be an object"] };
  }
  const doc = value;

  for (const field of REQUIRED_FIELDS) {
    if (!Object.hasOwn(doc, field)) fail(`$.${field}`, "is required");
  }

  if (Object.hasOwn(doc, "format") && doc.format !== FORMAT) {
    fail("$.format", isString(doc.format) && doc.format.startsWith("walkthrough/")
      ? `unsupported format "${doc.format}"; update your client`
      : `must be "${FORMAT}"`);
  }
  if (Object.hasOwn(doc, "id") && !validStateId(doc.id)) fail("$.id", "must be a safe state id");
  if (Object.hasOwn(doc, "createdAt")) {
    if (!isString(doc.createdAt) || Number.isNaN(Date.parse(doc.createdAt))) {
      fail("$.createdAt", "must be a valid date string");
    }
  }
  if (Object.hasOwn(doc, "cost") && doc.cost !== null && (!isNumber(doc.cost) || doc.cost < 0)) {
    fail("$.cost", "must be a non-negative number or null");
  }
  if (Object.hasOwn(doc, "before")) {
    if (!Array.isArray(doc.before)) fail("$.before", "must be an array of hunk ids");
    else doc.before.forEach((id, i) => { if (!isString(id)) fail(`$.before[${i}]`, "must be a string"); });
  }

  validateGenerator(doc.generator, errors);
  validateSource(doc.source, errors);
  validateTask(doc.task, errors);
  const hunkIds = validateDiff(doc.diff, errors);
  validateWalkthrough(doc.walkthrough, hunkIds, allowOutdated, errors);

  return { ok: errors.length === 0, errors };
}

function validateGenerator(generator, errors) {
  const fail = (path, message) => errors.push(`${path}: ${message}`);
  if (!isObject(generator)) {
    fail("$.generator", "must be an object");
    return;
  }
  for (const field of GENERATOR_FIELDS) {
    if (!Object.hasOwn(generator, field)) fail(`$.generator.${field}`, "is required");
  }
  for (const key of Object.keys(generator)) {
    if (!GENERATOR_FIELDS.includes(key)) fail(`$.generator.${key}`, "is not a valid generator field");
  }
  const stringFields = ["tool", "backend", "model", "language"];
  for (const field of stringFields) {
    if (Object.hasOwn(generator, field) && (!isString(generator[field]) || !generator[field])) {
      fail(`$.generator.${field}`, "must be a non-empty string");
    }
  }
  if (Object.hasOwn(generator, "version")
    && !(isString(generator.version) && generator.version) && !isNumber(generator.version)) {
    fail("$.generator.version", "must be a non-empty string or a number");
  }
  if (Object.hasOwn(generator, "promptVersion") && !isNumber(generator.promptVersion)) {
    fail("$.generator.promptVersion", "must be a number");
  }
  for (const [key, val] of Object.entries(generator)) {
    if (GENERATOR_FIELDS.includes(key) && leaksPath(val)) fail(`$.generator.${key}`, "must not contain an absolute or home path");
  }
}

function validateSource(source, errors) {
  const fail = (path, message) => errors.push(`${path}: ${message}`);
  if (!isObject(source)) {
    fail("$.source", "must be an object");
    return;
  }
  for (const field of SOURCE_FIELDS) {
    if (!Object.hasOwn(source, field)) fail(`$.source.${field}`, "is required");
  }
  for (const key of Object.keys(source)) {
    if (!SOURCE_FIELDS.includes(key)) fail(`$.source.${key}`, "is not a valid source field");
  }
  for (const field of ["kind", "key", "label", "repoName"]) {
    if (Object.hasOwn(source, field) && !isString(source[field])) fail(`$.source.${field}`, "must be a string");
  }
  for (const field of ["base", "head"]) {
    if (Object.hasOwn(source, field) && source[field] !== null && !isString(source[field])) {
      fail(`$.source.${field}`, "must be a string or null");
    }
  }
  for (const [key, val] of Object.entries(source)) {
    if (key === "label" && leaksLabel(val)) fail("$.source.label", "must not contain a home directory, drive, share or file URL");
    else if (SOURCE_FIELDS.includes(key) && key !== "label" && leaksPath(val)) fail(`$.source.${key}`, "must not contain an absolute or home path");
  }
}

function validateTask(task, errors) {
  const fail = (path, message) => errors.push(`${path}: ${message}`);
  if (task === null) return;
  if (!isObject(task)) {
    fail("$.task", "must be null or a metadata object");
    return;
  }
  for (const field of TASK_FIELDS) {
    if (!Object.hasOwn(task, field)) fail(`$.task.${field}`, "is required");
    else if (!isString(task[field])) fail(`$.task.${field}`, "must be a string");
  }
  for (const key of Object.keys(task)) {
    if (!TASK_FIELDS.includes(key)) fail(`$.task.${key}`, "is not allowed in task metadata");
  }
  for (const [key, val] of Object.entries(task)) {
    if (TASK_FIELDS.includes(key) && leaksPath(val)) fail(`$.task.${key}`, "must not contain an absolute or home path");
  }
}

function validateDiff(diff, errors) {
  const fail = (path, message) => errors.push(`${path}: ${message}`);
  const ids = new Set();
  if (!isObject(diff)) {
    fail("$.diff", "must be an object");
    return ids;
  }
  for (const field of ["files", "unread", "generatedPaths", "hunkCount", "fileCount"]) {
    if (!Object.hasOwn(diff, field)) fail(`$.diff.${field}`, "is required");
  }
  if (Object.hasOwn(diff, "hunkCount") && !isCount(diff.hunkCount)) fail("$.diff.hunkCount", "must be a non-negative integer");
  if (Object.hasOwn(diff, "fileCount") && !isCount(diff.fileCount)) fail("$.diff.fileCount", "must be a non-negative integer");
  if (Object.hasOwn(diff, "unread")) {
    if (!Array.isArray(diff.unread)) fail("$.diff.unread", "must be an array");
    else diff.unread.forEach((entry, i) => {
      if (!isObject(entry)) { fail(`$.diff.unread[${i}]`, "must be an object"); return; }
      if (!isString(entry.path)) fail(`$.diff.unread[${i}].path`, "must be a string");
      if (!isString(entry.why)) fail(`$.diff.unread[${i}].why`, "must be a string");
    });
  }
  if (Object.hasOwn(diff, "generatedPaths")) {
    if (!Array.isArray(diff.generatedPaths)) fail("$.diff.generatedPaths", "must be an array");
    else diff.generatedPaths.forEach((path, i) => {
      if (!isString(path)) fail(`$.diff.generatedPaths[${i}]`, "must be a string");
    });
  }
  if (Object.hasOwn(diff, "files")) {
    if (!Array.isArray(diff.files)) fail("$.diff.files", "must be an array");
    else diff.files.forEach((file, fi) => {
      const path = `$.diff.files[${fi}]`;
      if (!isObject(file)) { fail(path, "must be an object"); return; }
      for (const field of ["path", "oldPath", "status", "scope", "binary", "generated", "hunks"]) {
        if (!Object.hasOwn(file, field)) fail(`${path}.${field}`, "is required");
      }
      if (Object.hasOwn(file, "path") && (!isString(file.path) || !file.path)) fail(`${path}.path`, "must be a non-empty string");
      if (Object.hasOwn(file, "oldPath") && file.oldPath !== null && !isString(file.oldPath)) fail(`${path}.oldPath`, "must be a string or null");
      if (Object.hasOwn(file, "status") && (!isString(file.status) || !file.status)) fail(`${path}.status`, "must be a non-empty string");
      if (Object.hasOwn(file, "scope") && !isString(file.scope)) fail(`${path}.scope`, "must be a string");
      if (Object.hasOwn(file, "binary") && typeof file.binary !== "boolean") fail(`${path}.binary`, "must be a boolean");
      if (Object.hasOwn(file, "generated") && typeof file.generated !== "boolean") fail(`${path}.generated`, "must be a boolean");
      if (Object.hasOwn(file, "unread") && !isString(file.unread)) fail(`${path}.unread`, "must be a string");
      const allowedFileKeys = ["path", "oldPath", "status", "scope", "binary", "generated", "hunks", "unread"];
      for (const key of Object.keys(file)) {
        if (!allowedFileKeys.includes(key)) fail(`${path}.${key}`, "is not a valid file field");
      }
      if (Object.hasOwn(file, "hunks")) validateHunks(file.hunks, path, ids, fail);
    });
  }
  return ids;
}

function validateHunks(hunks, base, ids, fail) {
  if (!Array.isArray(hunks)) { fail(`${base}.hunks`, "must be an array"); return; }
  hunks.forEach((hunk, hi) => {
    const path = `${base}.hunks[${hi}]`;
    if (!isObject(hunk)) { fail(path, "must be an object"); return; }
    for (const field of ["id", "header", "context", "oldStart", "oldLines", "newStart", "newLines", "added", "deleted", "lines"]) {
      if (!Object.hasOwn(hunk, field)) fail(`${path}.${field}`, "is required");
    }
    if (Object.hasOwn(hunk, "id")) {
      if (!isString(hunk.id) || !hunk.id) fail(`${path}.id`, "must be a non-empty string");
      else if (ids.has(hunk.id)) fail(`${path}.id`, `duplicate hunk id "${hunk.id}"`);
      else ids.add(hunk.id);
    }
    if (Object.hasOwn(hunk, "header") && !isString(hunk.header)) fail(`${path}.header`, "must be a string");
    if (Object.hasOwn(hunk, "context") && !isString(hunk.context)) fail(`${path}.context`, "must be a string");
    for (const field of ["oldStart", "oldLines", "newStart", "newLines", "added", "deleted"]) {
      if (Object.hasOwn(hunk, field) && !isCount(hunk[field])) fail(`${path}.${field}`, "must be a non-negative integer");
    }
    const allowedHunkKeys = ["id", "header", "context", "oldStart", "oldLines", "newStart", "newLines", "added", "deleted", "lines"];
    for (const key of Object.keys(hunk)) {
      if (!allowedHunkKeys.includes(key)) fail(`${path}.${key}`, "is not a valid hunk field");
    }
    if (Object.hasOwn(hunk, "lines")) {
      if (!Array.isArray(hunk.lines)) fail(`${path}.lines`, "must be an array");
      else hunk.lines.forEach((line, li) => {
        const lp = `${path}.lines[${li}]`;
        if (!isObject(line)) { fail(lp, "must be a line object"); return; }
        if (!LINE_KINDS.includes(line.kind)) fail(`${lp}.kind`, `must be one of ${JSON.stringify(LINE_KINDS)}`);
        if (Object.hasOwn(line, "number") && !isNumber(line.number)) fail(`${lp}.number`, "must be a number when present");
        if (!isString(line.text)) fail(`${lp}.text`, "must be a string");
        for (const key of Object.keys(line)) {
          if (!["kind", "number", "text"].includes(key)) fail(`${lp}.${key}`, "is not a valid line field");
        }
      });
    }
  });
}

function validateWalkthrough(walkthrough, hunkIds, allowOutdated, errors) {
  const fail = (path, message) => errors.push(`${path}: ${message}`);
  if (!isObject(walkthrough)) {
    fail("$.walkthrough", "must be an object");
    return;
  }
  const refs = [];
  const refList = (value, path) => {
    if (!Array.isArray(value)) { fail(path, "must be an array of hunk ids"); return; }
    value.forEach((id, i) => {
      if (!isString(id)) fail(`${path}[${i}]`, "must be a string");
      else refs.push({ id, path: `${path}[${i}]` });
    });
  };

  for (const field of ["title", "summary"]) {
    if (!isString(walkthrough[field])) fail(`$.walkthrough.${field}`, "must be a string");
  }

  // Steps and their hunk references.
  const stepHunks = new Set();
  if (!Array.isArray(walkthrough.parts)) {
    fail("$.walkthrough.parts", "must be an array");
  } else {
    walkthrough.parts.forEach((part, pi) => {
      const path = `$.walkthrough.parts[${pi}]`;
      if (!isObject(part)) { fail(path, "must be an object"); return; }
      if (!isString(part.title)) fail(`${path}.title`, "must be a string");
      if (!isString(part.blurb)) fail(`${path}.blurb`, "must be a string");
      if (!Array.isArray(part.steps)) { fail(`${path}.steps`, "must be an array"); return; }
      part.steps.forEach((step, si) => {
        const sp = `${path}.steps[${si}]`;
        if (!isObject(step)) { fail(sp, "must be an object"); return; }
        if (!isString(step.id)) fail(`${sp}.id`, "must be a string");
        if (!isString(step.title)) fail(`${sp}.title`, "must be a string");
        if (!WEIGHTS.includes(step.weight)) fail(`${sp}.weight`, `must be one of ${JSON.stringify(WEIGHTS)}`);
        if (!isString(step.text)) fail(`${sp}.text`, "must be a string");
        if (!Array.isArray(step.notes)) {
          fail(`${sp}.notes`, "must be an array");
        } else {
          step.notes.forEach((note, ni) => {
            const np = `${sp}.notes[${ni}]`;
            if (!isObject(note)) { fail(np, "must be an object"); return; }
            if (!NOTE_KINDS.includes(note.kind)) fail(`${np}.kind`, `must be one of ${JSON.stringify(NOTE_KINDS)}`);
            if (!isString(note.text)) fail(`${np}.text`, "must be a string");
          });
        }
        const before = refs.length;
        refList(step.hunkIds, `${sp}.hunkIds`);
        for (const ref of refs.slice(before)) {
          if (stepHunks.has(ref.id)) fail(ref.path, `hunk "${ref.id}" appears in more than one step`);
          else stepHunks.add(ref.id);
        }
      });
    });
  }

  if (!Array.isArray(walkthrough.skipped)) {
    fail("$.walkthrough.skipped", "must be an array");
  } else {
    walkthrough.skipped.forEach((item, i) => {
      const path = `$.walkthrough.skipped[${i}]`;
      if (!isObject(item)) { fail(path, "must be an object"); return; }
      if (!isString(item.path)) fail(`${path}.path`, "must be a string");
      if (!isString(item.note)) fail(`${path}.note`, "must be a string");
    });
  }
  if (walkthrough.dropped !== undefined && !isCount(walkthrough.dropped)) {
    fail("$.walkthrough.dropped", "must be a non-negative integer");
  }
  if (walkthrough.omitted !== undefined) {
    if (!isObject(walkthrough.omitted)) fail("$.walkthrough.omitted", "must be an object");
    else for (const key of ["recap", "contracts"]) {
      if (!isCount(walkthrough.omitted[key])) fail(`$.walkthrough.omitted.${key}`, "must be a non-negative integer");
    }
  }

  // Contracts.
  if (walkthrough.contracts !== undefined) {
    if (!Array.isArray(walkthrough.contracts)) {
      fail("$.walkthrough.contracts", "must be an array");
    } else {
      walkthrough.contracts.forEach((page, ci) => {
        const path = `$.walkthrough.contracts[${ci}]`;
        if (!isObject(page)) { fail(path, "must be an object"); return; }
        if (!CONTRACT_KINDS.includes(page.kind)) fail(`${path}.kind`, `must be one of ${JSON.stringify(CONTRACT_KINDS)}`);
        for (const field of ["title", "summary", "impact"]) {
          if (!isString(page[field])) fail(`${path}.${field}`, "must be a string");
        }
        if (!COMPATIBILITY.includes(page.compatibility)) fail(`${path}.compatibility`, `must be one of ${JSON.stringify(COMPATIBILITY)}`);
        if (!Array.isArray(page.changes)) {
          fail(`${path}.changes`, "must be an array");
        } else {
          page.changes.forEach((change, chi) => {
            const cp = `${path}.changes[${chi}]`;
            if (!isObject(change)) { fail(cp, "must be an object"); return; }
            if (!isString(change.name)) fail(`${cp}.name`, "must be a string");
            if (!OPERATIONS.includes(change.operation)) fail(`${cp}.operation`, `must be one of ${JSON.stringify(OPERATIONS)}`);
            for (const field of ["before", "after", "detail"]) {
              if (!isString(change[field])) fail(`${cp}.${field}`, "must be a string");
            }
            refList(change.hunkIds, `${cp}.hunkIds`);
          });
        }
        if (!Array.isArray(page.rollout)) fail(`${path}.rollout`, "must be an array");
        else page.rollout.forEach((line, ri) => { if (!isString(line)) fail(`${path}.rollout[${ri}]`, "must be a string"); });
        if (page.paths !== undefined) {
          if (!Array.isArray(page.paths)) fail(`${path}.paths`, "must be an array");
          else page.paths.forEach((p, pi) => { if (!isString(p)) fail(`${path}.paths[${pi}]`, "must be a string"); });
        }
      });
    }
  }

  // Recap and architecture.
  if (walkthrough.recap !== undefined && walkthrough.recap !== null) {
    const recap = walkthrough.recap;
    if (!isObject(recap)) {
      fail("$.walkthrough.recap", "must be an object or null");
    } else {
      if (!Array.isArray(recap.changes)) {
        fail("$.walkthrough.recap.changes", "must be an array");
      } else {
        recap.changes.forEach((change, ci) => {
          const path = `$.walkthrough.recap.changes[${ci}]`;
          if (!isObject(change)) { fail(path, "must be an object"); return; }
          for (const field of ["description", "motivation"]) {
            if (!isString(change[field])) fail(`${path}.${field}`, "must be a string");
          }
          if (!Array.isArray(change.paths)) fail(`${path}.paths`, "must be an array");
          else change.paths.forEach((p, pi) => { if (!isString(p)) fail(`${path}.paths[${pi}]`, "must be a string"); });
        });
      }
      if (recap.other !== undefined) {
        if (!Array.isArray(recap.other)) fail("$.walkthrough.recap.other", "must be an array");
        else recap.other.forEach((p, pi) => { if (!isString(p)) fail(`$.walkthrough.recap.other[${pi}]`, "must be a string"); });
      }
      if (recap.architecture !== undefined) {
        const arch = recap.architecture;
        if (!isObject(arch)) {
          fail("$.walkthrough.recap.architecture", "must be an object");
        } else {
          for (const field of ["description", "mermaid"]) {
            if (!isString(arch[field])) fail(`$.walkthrough.recap.architecture.${field}`, "must be a string");
          }
          if (arch.components !== undefined) {
            if (!Array.isArray(arch.components)) fail("$.walkthrough.recap.architecture.components", "must be an array");
            else arch.components.forEach((component, ci) => {
              const path = `$.walkthrough.recap.architecture.components[${ci}]`;
              if (!isObject(component)) { fail(path, "must be an object"); return; }
              if (!isString(component.id)) fail(`${path}.id`, "must be a string");
              if (!Object.hasOwn(COMPONENT_LABELS, component.status)) fail(`${path}.status`, "is not a component status");
              for (const field of ["responsibility", "change"]) {
                if (!isString(component[field])) fail(`${path}.${field}`, "must be a string");
              }
              if (!Array.isArray(component.paths)) fail(`${path}.paths`, "must be an array");
              refList(component.hunkIds, `${path}.hunkIds`);
            });
          }
          if (arch.connections !== undefined) {
            if (!Array.isArray(arch.connections)) fail("$.walkthrough.recap.architecture.connections", "must be an array");
            else arch.connections.forEach((connection, ci) => {
              const path = `$.walkthrough.recap.architecture.connections[${ci}]`;
              if (!isObject(connection)) { fail(path, "must be an object"); return; }
              for (const field of ["from", "to", "label"]) {
                if (!isString(connection[field])) fail(`${path}.${field}`, "must be a string");
              }
              refList(connection.hunkIds, `${path}.hunkIds`);
            });
          }
          if (arch.groups !== undefined) {
            if (!Array.isArray(arch.groups)) fail("$.walkthrough.recap.architecture.groups", "must be an array");
            else arch.groups.forEach((group, gi) => {
              const path = `$.walkthrough.recap.architecture.groups[${gi}]`;
              if (!isObject(group)) { fail(path, "must be an object"); return; }
              for (const field of ["id", "title", "reason"]) {
                if (!isString(group[field])) fail(`${path}.${field}`, "must be a string");
              }
              if (!Array.isArray(group.nodes)) fail(`${path}.nodes`, "must be an array");
              refList(group.hunkIds, `${path}.hunkIds`);
            });
          }
        }
      }
    }
  }

  // Task asks.
  if (walkthrough.asks !== undefined && walkthrough.asks !== null) {
    if (!Array.isArray(walkthrough.asks)) {
      fail("$.walkthrough.asks", "must be null or an array");
    } else {
      walkthrough.asks.forEach((ask, ai) => {
        const path = `$.walkthrough.asks[${ai}]`;
        if (!isObject(ask)) { fail(path, "must be an object"); return; }
        if (!isString(ask.id)) fail(`${path}.id`, "must be a string");
        if (!isString(ask.text)) fail(`${path}.text`, "must be a string");
        if (!COVERAGE.includes(ask.coverage)) fail(`${path}.coverage`, `must be one of ${JSON.stringify(COVERAGE)}`);
        refList(ask.hunkIds, `${path}.hunkIds`);
      });
    }
  }

  if (!allowOutdated) {
    for (const ref of refs) {
      if (!hunkIds.has(ref.id)) fail(ref.path, `unknown hunk id "${ref.id}" (not in diff snapshot)`);
    }
  }
}

/** A document → the legacy cache-entry shape older clients and adapters still read. */
export function documentEntry(doc) {
  return {
    version: 1,
    key: doc.id,
    id: doc.id,
    model: doc.generator.model,
    language: doc.generator.language,
    backend: doc.generator.backend,
    generatedAt: Date.parse(doc.createdAt),
    cost: doc.cost,
    task: doc.task,
    before: doc.before,
    walkthrough: doc.walkthrough,
  };
}

/**
 * A legacy cache entry (no diff snapshot) over the current diff → a v1
 * document. Legacy task text/context are stripped; unknown models fall back
 * through `modelOf`. Stale references remain until validated with
 * `allowOutdated`.
 */
export function documentFromLegacy(entry, diff, sourceMeta, createdAt) {
  const legacy = isObject(entry) ? entry : {};
  const model = modelOf(legacy.model);
  const created = typeof createdAt === "number"
    ? new Date(createdAt).toISOString()
    : typeof createdAt === "string"
      ? createdAt
      : new Date(legacy.generatedAt ?? Date.now()).toISOString();
  return buildDocument({
    id: legacy.id ?? legacy.key,
    createdAt: created,
    generator: {
      tool: "herdr",
      version: legacy.version ?? 1,
      backend: model.backend,
      model: model.key,
      language: legacy.language ?? "en",
      promptVersion: legacy.promptVersion ?? PROMPT_VERSION,
    },
    source: sourceMeta,
    task: legacy.task ?? null,
    diff,
    walkthrough: legacy.walkthrough,
    before: legacy.before ?? [],
    cost: legacy.cost ?? null,
  });
}
