import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildDigest } from "../packages/core/src/digest.js";
import { numberLines } from "../packages/core/src/hunks.js";
import { normalize, overlay, PROMPT_VERSION } from "../packages/core/src/walkthrough.js";
import { taskKey } from "../packages/core/src/task.js";
import {
  FORMAT,
  snapshotDiff,
  buildDocument,
  serializeDocument,
  parseDocument,
  validateDocument,
  documentEntry,
  documentFromLegacy,
  portableLabel,
} from "../packages/core/src/format.js";

const patch = `diff --git a/a.txt b/a.txt
index 1111111..2222222 100644
--- a/a.txt
+++ b/a.txt
@@ -1,2 +1,2 @@
 one
-two
+three
@@ -10,2 +10,3 @@
 ten
+eleven
+twelve
`;

const rawWalkthrough = (extra = {}) => ({
  title: "Change a",
  summary: "One line changed.",
  recap: {
    changes: [{ description: "Change a", motivation: "Make it three.", paths: ["a.txt"] }],
    architecture: { description: "", mermaid: "" },
  },
  contracts: [
    {
      kind: "api",
      title: "Value changes",
      summary: "a.txt returns three.",
      compatibility: "breaking",
      impact: "Readers expecting two see three.",
      changes: [{ name: "value", operation: "modified", before: "two", after: "three", detail: "Changed the value.", hunks: ["h1"] }],
      rollout: ["Update readers."],
    },
  ],
  parts: [
    {
      title: "Work",
      blurb: "",
      steps: [
        { title: "Edit a", text: "a changed from two to three.", weight: "key", hunks: ["h1"], notes: [{ kind: "choice", text: "Three is clearer." }] },
        { title: "Edit b", text: "More lines were added.", weight: "normal", hunks: ["h2"], notes: [] },
      ],
    },
  ],
  skipped: [],
  asks: [{ text: "Make a return three", hunks: ["h1"], coverage: "seen" }],
  ...extra,
});

const generator = {
  tool: "test",
  version: "0.11.0",
  backend: "claude",
  model: "haiku",
  language: "en",
  promptVersion: PROMPT_VERSION,
};

const source = {
  kind: "uncommitted",
  key: "uncommitted",
  label: "Uncommitted local changes.",
  repoName: "repo",
  base: null,
  head: null,
};

const digest = buildDigest([{ scope: "working", patch }]);
const walkthrough = normalize(rawWalkthrough(), digest.idByAlias, digest.digestFiles, { asks: true });
const sourceMeta = source;

test("buildDocument builds a portable v1 document and strips task text and context", () => {
  const doc = buildDocument({
    id: "doc-1",
    createdAt: "2026-12-19T12:00:00.000Z",
    generator,
    source,
    task: { from: "own", label: "Your task", short: "Fix a", key: "tk", text: "secret task", context: "secret context" },
    diff: digest,
    walkthrough,
    before: ["old:missing"],
    cost: 0.002,
  });
  assert.equal(doc.format, "walkthrough/v1");
  assert.equal(doc.id, "doc-1");
  assert.equal(doc.createdAt, "2026-12-19T12:00:00.000Z");
  assert.deepEqual(doc.task, { from: "own", label: "Your task", short: "Fix a", key: "tk" });
  assert.deepEqual(doc.diff.files[0].hunks[0].lines[0], { kind: " ", number: 1, text: "one" });
  assert.deepEqual(doc.before, ["old:missing"]);
  assert.equal(doc.cost, 0.002);
  assert.equal(validateDocument(doc).ok, true, "new document is valid");

  const text = serializeDocument(doc);
  assert.equal(text, JSON.stringify(doc));
  assert.doesNotMatch(text, /secret task/);
  assert.doesNotMatch(text, /secret context/);
});

test("validateDocument rejects future versions, task leaks and repeated steps", () => {
  const doc = buildDocument({
    id: "doc-1",
    generator,
    source,
    task: { from: "own", label: "Your task", short: "Fix a", key: "tk", text: "secret task", context: "secret context" },
    diff: digest,
    walkthrough,
    before: ["old:missing"],
    cost: 0.002,
  });
  assert.equal(doc.format, "walkthrough/v1");
  assert.deepEqual(doc.task, { from: "own", label: "Your task", short: "Fix a", key: "tk" });
  assert.deepEqual(doc.diff.files[0].hunks[0].lines[0], { kind: " ", number: 1, text: "one" });
  assert.equal(validateDocument(doc).ok, true);
  assert.equal(validateDocument({ ...doc, format: "walkthrough/v2" }).ok, false);
  const future = parseDocument(JSON.stringify({ ...doc, format: "walkthrough/v2" }));
  assert.equal(future.ok, false);
  assert.match(future.errors.join(" "), /update your client/);
  assert.equal(validateDocument({ ...doc, task: { ...doc.task, text: "leak" } }).ok, false);
  assert.equal(
    validateDocument({ ...doc, walkthrough: { ...walkthrough, parts: [...walkthrough.parts, walkthrough.parts[0]] } }).ok,
    false,
  );
});

test("parseDocument never throws on malformed JSON", () => {
  for (const bad of ["{", "", "[]", "null"]) {
    let result;
    assert.doesNotThrow(() => { result = parseDocument(bad); });
    assert.equal(result.ok, false);
    assert.ok(result.errors.length > 0);
    assert.equal(result.doc, null);
  }
});

test("roundtrip preserves documents and unknown additive top-level fields", () => {
  const doc = buildDocument({
    id: "doc-1",
    createdAt: "2026-12-19T12:00:00.000Z",
    generator,
    source,
    task: null,
    diff: digest,
    walkthrough,
    before: [],
    cost: null,
  });
  const parsed = parseDocument(serializeDocument(doc));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.doc, doc);

  const extended = { ...doc, futureField: { nested: [1, 2, 3] }, extra: "kept" };
  assert.equal(validateDocument(extended).ok, true);
  const reparsed = parseDocument(serializeDocument(extended));
  assert.equal(reparsed.ok, true);
  assert.deepEqual(reparsed.doc, extended);
  assert.deepEqual(reparsed.doc.futureField, { nested: [1, 2, 3] });
});

test("validateDocument enforces required fields, hunk references and line shapes", () => {
  const doc = buildDocument({
    id: "doc-1",
    createdAt: "2026-12-19T12:00:00.000Z",
    generator,
    source,
    task: null,
    diff: digest,
    walkthrough,
    before: [],
    cost: null,
  });
  assert.equal(validateDocument(doc).ok, true);

  for (const field of ["format", "id", "createdAt", "generator", "source", "task", "diff", "walkthrough", "before", "cost"]) {
    const copy = { ...doc };
    delete copy[field];
    assert.equal(validateDocument(copy).ok, false, `missing ${field} is invalid`);
  }

  // Every reference site must resolve unless allowOutdated is set.
  const missing = "working:a.txt:missing";
  const breakRef = (mutate) => {
    const w = structuredClone(doc.walkthrough);
    mutate(w);
    const broken = { ...doc, walkthrough: w };
    assert.equal(validateDocument(broken).ok, false);
    assert.equal(validateDocument(broken, { allowOutdated: true }).ok, true);
  };
  breakRef((w) => { w.parts[0].steps[0].hunkIds = [missing]; });
  breakRef((w) => { w.asks[0].hunkIds = [missing]; });
  breakRef((w) => { w.contracts[0].changes[0].hunkIds = [missing]; });
  breakRef((w) => {
    w.recap.architecture.mermaid = 'flowchart TB\nA["Entry"]';
    w.recap.architecture.components = [{ id: "A", status: "modified", responsibility: "Handles", change: "Changed", paths: ["a.txt"], hunkIds: [missing] }];
  });

  // A hunk may appear in at most one step.
  const duplicate = structuredClone(doc.walkthrough);
  duplicate.parts[0].steps.push({ ...duplicate.parts[0].steps[0], id: "s3" });
  assert.equal(validateDocument({ ...doc, walkthrough: duplicate }).ok, false);

  // Line objects have exact kind/number/text shapes.
  const badLine = structuredClone(doc);
  badLine.diff.files[0].hunks[0].lines[0] = { kind: "?", number: 1, text: "one" };
  assert.equal(validateDocument(badLine).ok, false);
  const badNumber = structuredClone(doc);
  badNumber.diff.files[0].hunks[0].lines[0] = { kind: " ", number: "1", text: "one" };
  assert.equal(validateDocument(badNumber).ok, false);
  const badText = structuredClone(doc);
  badText.diff.files[0].hunks[0].lines[0] = { kind: " ", number: 1, text: 7 };
  assert.equal(validateDocument(badText).ok, false);
  const metaLine = structuredClone(doc);
  metaLine.diff.files[0].hunks[0].lines.push({ kind: "meta", text: "\\ No newline at end of file" });
  assert.equal(validateDocument(metaLine).ok, true);
});

test("documents never carry task text/context, absolute paths or home paths", () => {
  const doc = buildDocument({
    id: "doc-1",
    generator,
    source: { ...source, top: "/Users/alice/repo", extra: "nope" },
    task: { from: "own", label: "Your task", short: "Fix a", key: "tk", text: "secret task", context: "secret context" },
    diff: digest,
    walkthrough,
  });
  assert.equal("top" in doc.source, false);
  assert.equal("extra" in doc.source, false);
  assert.deepEqual(Object.keys(doc.task).sort(), ["from", "key", "label", "short"]);
  const text = serializeDocument(doc);
  assert.doesNotMatch(text, /secret task|secret context|\/Users\/alice/);

  assert.equal(validateDocument({ ...doc, source: { ...doc.source, label: "Read from /Users/alice/repo" } }).ok, false);
  assert.equal(validateDocument({ ...doc, source: { ...doc.source, top: "/Users/alice/repo" } }).ok, false);
  assert.equal(validateDocument({ ...doc, source: { ...doc.source, repoName: "~/repo" } }).ok, false);
  assert.equal(validateDocument({ ...doc, generator: { ...doc.generator, tool: "/opt/tool" } }).ok, false);
  assert.equal(validateDocument({ ...doc, task: { ...doc.task, context: "leak" } }).ok, false);
});

test("privacy path detection covers arbitrary Unix roots and Windows paths but allows relative paths and URLs", () => {
  const doc = buildDocument({
    id: "doc-1",
    generator,
    source,
    task: { from: "own", label: "Your task", short: "Fix a", key: "tk" },
    diff: digest,
    walkthrough,
  });
  assert.equal(validateDocument(doc).ok, true);

  const leaking = [
    ["home directory path in source label", { source: { ...doc.source, label: "Read from /home/alice/repo" } }],
    ["Unix path in source repoName", { source: { ...doc.source, repoName: "/workspace/repo" } }],
    ["Windows drive path in source label", { source: { ...doc.source, label: "Checkout C:\\Users\\alice\\repo" } }],
    ["Windows forward-slash drive path", { source: { ...doc.source, repoName: "C:/Users/alice/repo" } }],
    ["Windows UNC path", { source: { ...doc.source, label: "Share \\\\server\\share\\repo" } }],
    ["Windows home path", { source: { ...doc.source, label: "From ~\\repo" } }],
    ["file URL", { source: { ...doc.source, label: "See file:///workspace/repo" } }],
    ["Windows path in generator tool", { generator: { ...doc.generator, tool: "C:\\tools\\walkthrough" } }],
    ["Unix path in task short", { task: { ...doc.task, short: "Fix /workspace/repo" } }],
    ["Unix path in task label", { task: { ...doc.task, label: "Fix /workspace/repo" } }],
    ["Unix path in source key", { source: { ...doc.source, key: "pr:/workspace/repo" } }],
    ["Unix path in source head", { source: { ...doc.source, head: "/workspace/repo" } }],
  ];
  for (const [name, change] of leaking) {
    assert.equal(validateDocument({ ...doc, ...change }).ok, false, name);
  }

  const allowed = [
    ["path-like tokens in a source label", { source: { ...doc.source, label: "Pull request #7 (\"Add /health endpoint\"), fix redirect to /login" } }],
    ["home shorthand and API paths in a source label", { source: { ...doc.source, label: "Use ~/.config for settings (see /api/v2)" } }],
    ["Unix-looking path in a source label", { source: { ...doc.source, label: "Read from /workspace/repo" } }],
    ["relative source paths", { source: { ...doc.source, label: "Touches src/a.js, ./index.js and ../shared/util.js" } }],
    ["branch names", { source: { ...doc.source, base: "origin/main", head: "feat/absolute-paths" } }],
    ["https URL", { source: { ...doc.source, label: "PR https://github.com/acme/repo/pull/12" } }],
    ["spaced slash", { source: { ...doc.source, label: "Status: on / off" } }],
  ];
  for (const [name, change] of allowed) {
    const result = validateDocument({ ...doc, ...change });
    assert.equal(result.ok, true, `${name}: ${result.errors.join("; ")}`);
  }
});

test("portableLabel keeps free text and removes the repository and home paths from a label", () => {
  const doc = buildDocument({
    id: "doc-1",
    generator,
    source,
    task: { from: "own", label: "Your task", short: "Fix a", key: "tk" },
    diff: digest,
    walkthrough,
  });
  assert.equal(portableLabel("Add /health endpoint", ["/synthetic/repo"]), "Add /health endpoint");
  const built = buildDocument({
    id: "safe", generator, source: { ...source, label: "See /home/ömer and /Users/alice" },
    diff: digest, walkthrough,
  });
  assert.equal(built.source.label, "See … and …");
  for (const path of ["/Users/alice", "/home/ömer"]) {
    for (const label of [path, `See (${path}), then /health`, `${path}/src`]) {
      assert.equal(validateDocument({ ...doc, source: { ...doc.source, label } }).ok, false);
      assert.equal(portableLabel(label), label.replace(path, "…"));
    }
  }
  const inRepo = portableLabel("Fix /synthetic/repo/src/a.js and /synthetic/repository", ["/synthetic/repo"]);
  assert.equal(inRepo.includes("/synthetic/repo"), false);
  const home = portableLabel("Read /Users/alice/work/app, C:\\Users\\bob\\app and \\\\server\\share", []);
  assert.doesNotMatch(home, /alice|bob|server|Users/);
  assert.equal(portableLabel(home, []), home, "sanitizing is idempotent");
  for (const label of [inRepo, home]) {
    const result = validateDocument({ ...doc, source: { ...doc.source, label } });
    assert.equal(result.ok, true, result.errors.join("; "));
  }
});

test("the checked fixture satisfies the validator and the published schema", () => {
  const fixture = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/walkthrough-v1.json", import.meta.url)), "utf8"));
  const schema = JSON.parse(readFileSync(fileURLToPath(new URL("../schemas/walkthrough.v1.schema.json", import.meta.url)), "utf8"));

  const result = validateDocument(fixture);
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(schema.type, "object");
  assert.equal(schema.properties.format.const, FORMAT);
  assert.deepEqual(
    [...schema.required].sort(),
    ["before", "cost", "createdAt", "diff", "format", "generator", "id", "source", "task", "walkthrough"],
  );
  for (const field of schema.required) assert.ok(Object.hasOwn(fixture, field), `fixture has ${field}`);
  assert.equal(fixture.format, schema.properties.format.const);
  for (const field of ["generator", "source", "diff"]) {
    const property = schema.properties[field].$ref
      ? schema.$defs[schema.properties[field].$ref.split("/").pop()]
      : schema.properties[field];
    for (const key of property.required) {
      assert.ok(Object.hasOwn(fixture[field], key), `fixture ${field}.${key}`);
    }
  }
});

test("snapshotDiff snapshots files and numbered lines with counts", () => {
  const diff = { ...digest, unread: [{ path: "big.bin", why: "Not read: larger than 1 MB." }] };
  const snap = snapshotDiff(diff);
  assert.equal(snap.unread.length, 1);
  assert.deepEqual(snap.unread[0], { path: "big.bin", why: "Not read: larger than 1 MB." });
  assert.deepEqual(snap.generatedPaths, digest.generatedPaths);
  assert.equal(snap.hunkCount, digest.hunkCount);
  assert.equal(snap.fileCount, digest.fileCount);
  assert.deepEqual(snap.files[0].hunks[0].lines, [
    { kind: " ", number: 1, text: "one" },
    { kind: "-", number: 2, text: "two" },
    { kind: "+", number: 2, text: "three" },
  ]);
  assert.equal(snap.files[0].generated, false);
  assert.equal(Array.isArray(digest.files[0].hunks[0].lines), true);
  assert.equal(typeof digest.files[0].hunks[0].lines[0], "string", "input diff is not mutated");
});

test("numberLines accepts raw string lines and already-numbered snapshot objects", () => {
  const raw = parseDiffHunk();
  const numbered = numberLines(raw);
  assert.deepEqual(numbered, [
    { kind: " ", number: 1, text: "one" },
    { kind: "-", number: 2, text: "two" },
    { kind: "+", number: 2, text: "three" },
    { kind: "meta", text: "\\ No newline at end of file" },
  ]);
  const again = numberLines({ lines: numbered });
  assert.deepEqual(again, numbered);
  assert.notEqual(again[0], numbered[0]);
  assert.notEqual(again[1], numbered[1]);
  again[0].text = "changed";
  assert.equal(numbered[0].text, "one");
});

test("overlay works offline against the document's own diff files", () => {
  const firstStepOnly = {
    ...walkthrough,
    parts: [{ ...walkthrough.parts[0], steps: [walkthrough.parts[0].steps[0]] }],
  };
  const doc = buildDocument({
    id: "doc-1",
    generator,
    source,
    task: null,
    diff: digest,
    walkthrough: firstStepOnly,
    before: [],
    cost: null,
  });
  assert.equal(validateDocument(doc).ok, true);
  const view = overlay(doc.walkthrough, doc.diff.files);
  assert.equal(view.steps.length, 1);
  assert.equal(view.steps[0].outdated, false);
  assert.equal(view.steps[0].found[0].hunk.id, digest.idByAlias.h1);
  assert.equal(view.outdated, 0);
  assert.equal(view.uncovered.length, 1);
  assert.equal(view.uncovered[0].file.path, "a.txt");
  assert.equal(view.uncovered[0].hunks.length, 1);
  assert.equal(view.uncovered[0].hunks[0].id, digest.idByAlias.h2);
});

test("documentFromLegacy builds a stale v1 document that passes only with allowOutdated", () => {
  const fullDigest = buildDigest([{ scope: "working", patch }]);
  const fullWalkthrough = normalize(rawWalkthrough(), fullDigest.idByAlias, fullDigest.digestFiles, { asks: true });
  const missingId = fullDigest.idByAlias.h2;
  const diffWithoutThatHunk = {
    ...fullDigest,
    files: fullDigest.files.map((file) => ({ ...file, hunks: file.hunks.filter((h) => h.id !== missingId) })),
    hunkCount: fullDigest.hunkCount - 1,
  };

  const legacyEntry = {
    key: "legacy",
    model: "haiku",
    language: "en",
    generatedAt: 1,
    cost: 0.004,
    walkthrough: fullWalkthrough,
    before: ["old:gone"],
    task: { from: "own", label: "Your task", short: "Fix a", text: "secret task", context: "secret context" },
  };
  const stale = documentFromLegacy(legacyEntry, diffWithoutThatHunk, sourceMeta, "2026-01-01T00:00:00.000Z");
  assert.equal(stale.format, "walkthrough/v1");
  assert.equal(stale.id, "legacy");
  assert.equal(stale.createdAt, "2026-01-01T00:00:00.000Z");
  assert.equal(stale.generator.tool, "herdr");
  assert.equal(stale.generator.version, 1);
  assert.equal(stale.generator.backend, "claude");
  assert.equal(stale.generator.model, "haiku");
  assert.equal(stale.generator.language, "en");
  assert.equal(stale.generator.promptVersion, PROMPT_VERSION);
  assert.deepEqual(stale.source, sourceMeta);
  assert.equal(stale.task.key, taskKey(legacyEntry.task));
  assert.deepEqual(Object.keys(stale.task).sort(), ["from", "key", "label", "short"]);
  assert.deepEqual(stale.before, ["old:gone"]);
  assert.equal(stale.cost, 0.004);
  assert.equal(typeof stale.diff.files[0].hunks[0].lines[0].text, "string");
  assert.equal(validateDocument(stale).ok, false);
  assert.equal(validateDocument(stale, { allowOutdated: true }).ok, true);

  const unknownModel = documentFromLegacy(
    { key: "k2", model: "mystery-model", language: "pl", version: 2, walkthrough: fullWalkthrough },
    fullDigest,
    sourceMeta,
    "2026-01-01T00:00:00.000Z",
  );
  assert.equal(unknownModel.generator.backend, "claude");
  assert.equal(unknownModel.generator.model, "haiku");
  assert.equal(unknownModel.generator.version, 2);
  assert.equal(unknownModel.generator.language, "pl");
  assert.equal(unknownModel.task, null);
  assert.equal(validateDocument(unknownModel).ok, true);
});

test("documentEntry maps a document to the legacy entry shape", () => {
  const doc = buildDocument({
    id: "doc-9",
    createdAt: "2026-12-19T12:00:00.000Z",
    generator,
    source,
    task: { from: "own", label: "Your task", short: "Fix a", key: "tk" },
    diff: digest,
    walkthrough,
    before: ["old:missing"],
    cost: 0.01,
  });
  const entry = documentEntry(doc);
  assert.deepEqual(entry, {
    version: 1,
    key: "doc-9",
    id: "doc-9",
    model: "haiku",
    language: "en",
    backend: "claude",
    generatedAt: Date.parse("2026-12-19T12:00:00.000Z"),
    cost: 0.01,
    task: doc.task,
    before: doc.before,
    walkthrough: doc.walkthrough,
  });
});

function parseDiffHunk() {
  return {
    oldStart: 1,
    newStart: 1,
    lines: [" one", "-two", "+three", "\\ No newline at end of file"],
  };
}
