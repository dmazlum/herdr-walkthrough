import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDigest } from "../packages/core/src/digest.js";
import { normalize, PROMPT_VERSION } from "../packages/core/src/walkthrough.js";
import { placeKey } from "../packages/core/src/cache.js";
import { longHash } from "../packages/core/src/hash.js";
import {
  buildDocument,
  documentEntry,
  documentFromLegacy,
  parseDocument,
  serializeDocument,
  validateDocument,
} from "../packages/core/src/format.js";
import { legacyDir, paths, readJson, writeJson, copyTree, removeTree } from "../packages/core/src/runtime.js";
import {
  MAX_ENTRIES,
  MAX_ENTRY_BYTES,
  LOCK_STALE_MS,
  LOCK_WAIT_MS,
  initState,
  ensureState,
  withLock,
  readDocument,
  writeDocument,
  hasStoredEntry,
  touchDocument,
  evictDocuments,
  readPointer,
  writePointer,
  findStoredWalkthrough,
  loadRead,
  saveRead,
  readPreferences,
  writePreferences,
  defaultConfig,
  loadConfig,
  saveConfig,
  setConfigValue,
  autoConsent,
  resolveDefault,
} from "../packages/core/src/state.js";
import { createComment, listComments } from "../packages/core/src/comment-store.js";
import { makeTempRuntime } from "./helpers/temp-runtime.js";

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

const rawWalkthrough = () => ({
  title: "Change a",
  summary: "One line changed.",
  recap: {
    changes: [{ description: "Change a", motivation: "Make it three.", paths: ["a.txt"] }],
    architecture: { description: "", mermaid: "" },
  },
  contracts: [],
  parts: [
    {
      title: "Work",
      blurb: "",
      steps: [
        { title: "Edit a", text: "a changed from two to three.", weight: "key", hunks: ["h1"], notes: [] },
        { title: "Edit b", text: "More lines were added.", weight: "normal", hunks: ["h2"], notes: [] },
      ],
    },
  ],
  skipped: [],
  asks: [{ text: "Make a return three", hunks: ["h1"], coverage: "seen" }],
});

const generator = {
  tool: "herdr",
  version: "0.11.0",
  backend: "claude",
  model: "haiku",
  language: "en",
  promptVersion: PROMPT_VERSION,
};

const sourceMeta = {
  kind: "uncommitted",
  key: "uncommitted",
  label: "Uncommitted local changes.",
  repoName: "repo",
  base: null,
  head: null,
};

const digest = buildDigest([{ scope: "working", patch }]);
const walkthrough = normalize(rawWalkthrough(), digest.idByAlias, digest.digestFiles, { asks: true });

function makeDoc(id, extra = {}) {
  return buildDocument({
    id,
    createdAt: "2026-12-19T12:00:00.000Z",
    generator,
    source: sourceMeta,
    task: null,
    diff: digest,
    walkthrough,
    before: [],
    cost: null,
    ...extra,
  });
}

function legacyEntry(key, overrides = {}) {
  return {
    version: 1,
    key,
    model: "haiku",
    language: "en",
    generatedAt: 1_700_000_000_000,
    cost: 0.004,
    walkthrough,
    before: [],
    task: { from: "own", label: "Your task", short: "Fix a", text: "secret task", context: "secret context" },
    ...overrides,
  };
}

async function seedLegacy(runtime, home) {
  const legacy = `${home}/.herdr/walkthrough`;
  const files = {
    "entries/old.json": '{"legacy":"entry"}',
    "pointers/place.json": '{"key":"old"}',
    "read/repo.json": '{"a.txt:123":5}',
    "preferences.md": "Be concise.\n",
    "turns/repo/turn-1/start.meta": "tree=abc\n",
    "jobs/place/meta.json": '{"job":true}',
    "recorders/repo": "owner",
    "failed/job/out.json": '{"bad":true}',
  };
  for (const [rel, text] of Object.entries(files)) {
    await runtime.writeFile(`${legacy}/${rel}`, text);
  }
  return { legacy, files };
}

test("runtime helpers: paths, readJson/writeJson, copyTree and removeTree", async (t) => {
  const { runtime, home, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  assert.equal(paths(runtime).data, `${home}/.walkthrough`);
  assert.equal(legacyDir(runtime), `${home}/.herdr/walkthrough`);
  assert.equal(paths(runtime).marker, `${home}/.walkthrough/migrated-from-legacy.json`);

  assert.equal(await readJson(runtime, `${home}/missing.json`), null);
  await writeJson(runtime, `${home}/nested/state.json`, { ok: true });
  assert.deepEqual(await readJson(runtime, `${home}/nested/state.json`), { ok: true });
  await runtime.writeFile(`${home}/nested/broken.json`, "{");
  assert.equal(await readJson(runtime, `${home}/nested/broken.json`), null);

  await runtime.mkdirp(`${home}/from/sub`);
  await runtime.writeFile(`${home}/from/a.txt`, "A");
  await runtime.writeFile(`${home}/from/sub/b.txt`, "B");
  await copyTree(runtime, `${home}/from`, `${home}/to`);
  assert.equal(await runtime.readFile(`${home}/to/a.txt`), "A");
  assert.equal(await runtime.readFile(`${home}/to/sub/b.txt`), "B");
  await runtime.writeFile(`${home}/from/a.txt`, "changed");
  await copyTree(runtime, `${home}/from`, `${home}/to`, { overwrite: false });
  assert.equal(await runtime.readFile(`${home}/to/a.txt`), "A", "existing files are skipped without overwrite");
  await copyTree(runtime, `${home}/from`, `${home}/to`, { overwrite: true });
  assert.equal(await runtime.readFile(`${home}/to/a.txt`), "changed");
  await removeTree(runtime, `${home}/to`);
  assert.equal(await runtime.stat(`${home}/to`), null);
});

test("copyTree writes through a temporary sibling and a failed copy leaves no partial destination", async (t) => {
  const { runtime, home, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await runtime.writeFile(`${home}/from.txt`, "new content");
  await runtime.writeFile(`${home}/to.txt`, "old content");
  const originalCopy = runtime.copyFile;
  runtime.copyFile = async (from, to) => {
    await runtime.writeFile(to, "partial");
    throw new Error("interrupted copy");
  };
  await assert.rejects(() => copyTree(runtime, `${home}/from.txt`, `${home}/to.txt`, { overwrite: true }), /interrupted copy/);
  assert.equal(await runtime.readFile(`${home}/to.txt`), "old content", "destination is untouched until the atomic rename");
  const leftovers = (await runtime.readdir(home)).filter((name) => name !== "from.txt" && name !== "to.txt" && name !== "bin");
  assert.deepEqual(leftovers, [], "failed copy removes its temporary sibling");

  // A retry succeeds through the same temporary-plus-rename path.
  runtime.copyFile = originalCopy;
  await copyTree(runtime, `${home}/from.txt`, `${home}/to.txt`, { overwrite: true });
  assert.equal(await runtime.readFile(`${home}/to.txt`), "new content");
});

test("initState retries a migration whose file copy was interrupted without keeping a partial file", async (t) => {
  const { runtime, home, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  const legacy = `${home}/.herdr/walkthrough`;
  const entryText = '{"legacy":"entry"}';
  await runtime.writeFile(`${legacy}/entries/old.json`, entryText);
  await runtime.writeFile(`${legacy}/preferences.md`, "Be concise.\n");

  const originalCopy = runtime.copyFile;
  let failed = false;
  runtime.copyFile = async (from, to) => {
    if (!failed && from.endsWith("/entries/old.json")) {
      failed = true;
      await runtime.writeFile(to, '{"partial":');
      throw new Error("interrupted migration");
    }
    return originalCopy(from, to);
  };
  await assert.rejects(() => initState(runtime), /interrupted migration/);
  assert.equal(await runtime.stat(`${home}/.walkthrough/entries/old.json`), null, "no partial entry is visible at the final path");
  assert.equal(await runtime.stat(paths(runtime).marker), null);
  assert.deepEqual(await runtime.readdir(`${home}/.walkthrough/entries`), []);

  runtime.copyFile = originalCopy;
  const retried = await initState(runtime);
  assert.equal(retried.migrated, true);
  assert.equal(await runtime.readFile(`${home}/.walkthrough/entries/old.json`), entryText);
  assert.equal(await runtime.readFile(`${home}/.walkthrough/preferences.md`), "Be concise.\n");
  assert.equal(typeof (await readJson(runtime, paths(runtime).marker)).at, "number");
});

test("initState creates the canonical directory and leaves no marker without legacy data", async (t) => {
  const { runtime, home, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  const { dir, migrated } = await initState(runtime);
  assert.equal(dir, `${home}/.walkthrough`);
  assert.equal(paths(runtime).entries, `${dir}/entries`);
  assert.equal(await runtime.stat(paths(runtime).marker), null);
  assert.equal(migrated, false);
  assert.deepEqual(await runtime.readdir(paths(runtime).entries), []);
  assert.equal((await runtime.stat(paths(runtime).locks)).isDirectory, true);
});

test("WALKTHROUGH_HOME overrides the data directory", async (t) => {
  const root = await makeTempRuntime();
  t.after(root.cleanup);
  const custom = `${root.dirs.root}/custom-home`;
  const envRuntime = { ...root.runtime, env: (name) => (name === "WALKTHROUGH_HOME" ? custom : root.runtime.env(name)) };
  const { dir } = await initState(envRuntime);
  assert.equal(dir, custom);
  assert.equal(paths(envRuntime).entries, `${custom}/entries`);
});

test("initState copies only the durable legacy folders once and never modifies legacy", async (t) => {
  const { runtime, home, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  const { legacy, files } = await seedLegacy(runtime, home);
  const before = {};
  for (const [rel] of Object.entries(files)) {
    before[rel] = await runtime.readFile(`${legacy}/${rel}`);
  }

  const first = await initState(runtime);
  assert.equal(first.migrated, true);
  assert.equal(first.dir, `${home}/.walkthrough`);
  assert.equal(await runtime.readFile(`${home}/.walkthrough/entries/old.json`), files["entries/old.json"]);
  assert.equal(await runtime.readFile(`${home}/.walkthrough/pointers/place.json`), files["pointers/place.json"]);
  assert.equal(await runtime.readFile(`${home}/.walkthrough/read/repo.json`), files["read/repo.json"]);
  assert.equal(await runtime.readFile(`${home}/.walkthrough/preferences.md`), files["preferences.md"]);
  assert.equal(await runtime.readFile(`${home}/.walkthrough/turns/repo/turn-1/start.meta`), files["turns/repo/turn-1/start.meta"]);
  assert.equal(await runtime.stat(`${home}/.walkthrough/jobs/place/meta.json`), null);
  assert.equal(await runtime.stat(`${home}/.walkthrough/failed/job/out.json`), null);
  assert.equal(await runtime.stat(`${home}/.walkthrough/recorders/repo`), null);

  for (const [rel, text] of Object.entries(files)) {
    assert.equal(await runtime.readFile(`${legacy}/${rel}`), before[rel], `legacy ${rel} unchanged`);
  }
  const marker = await readJson(runtime, paths(runtime).marker);
  assert.equal(marker.from, legacyDir(runtime));
  assert.equal(typeof marker.at, "number");

  // A destination edit survives a second start, and a later legacy file is not copied.
  await runtime.writeFile(`${home}/.walkthrough/entries/old.json`, '{"edited":true}');
  await runtime.writeFile(`${legacy}/entries/later.json`, '{"later":true}');
  const second = await initState(runtime);
  assert.equal(second.migrated, false);
  assert.equal(await runtime.readFile(`${home}/.walkthrough/entries/old.json`), '{"edited":true}');
  assert.equal(await runtime.stat(`${home}/.walkthrough/entries/later.json`), null);

  // Existing destination files are skipped by the migration copy.
  const other = await makeTempRuntime();
  t.after(other.cleanup);
  const seeded = await seedLegacy(other.runtime, other.home);
  await other.runtime.writeFile(`${other.home}/.walkthrough/entries/old.json`, '{"already":true}');
  const third = await initState(other.runtime);
  assert.equal(third.migrated, true);
  assert.equal(await other.runtime.readFile(`${other.home}/.walkthrough/entries/old.json`), '{"already":true}');
  assert.ok(seeded.files["entries/old.json"]);
});

test("initState does nothing when the migration marker already exists", async (t) => {
  const { runtime, home, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await writeJson(runtime, paths(runtime).marker, { from: "/old", at: 1 });
  const legacy = legacyDir(runtime);
  await runtime.mkdirp(`${legacy}/entries`);
  await runtime.writeFile(`${legacy}/entries/old.json`, '{"legacy":true}');
  const { migrated } = await initState(runtime);
  assert.equal(migrated, false);
  assert.equal(await runtime.stat(`${home}/.walkthrough/entries/old.json`), null);
});

test("writeDocument/readDocument roundtrip valid v1 documents and ignore corrupt or future files", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  const doc = makeDoc("doc-1");
  assert.equal(await writeDocument(runtime, doc), doc);
  assert.deepEqual(await readDocument(runtime, "doc-1"), doc);
  assert.equal(await hasStoredEntry(runtime, "doc-1"), true);
  assert.equal(await hasStoredEntry(runtime, "missing"), false);
  assert.equal(await readDocument(runtime, "missing"), null);
  assert.deepEqual(await runtime.readdir(paths(runtime).entries), ["doc-1.json"], "no temp files remain");

  // Unknown additive top-level fields survive a write/read roundtrip.
  const extended = { ...doc, futureField: { nested: [1, 2, 3] }, extra: "kept" };
  await writeDocument(runtime, extended);
  assert.deepEqual(await readDocument(runtime, "doc-1"), extended);

  await runtime.writeFile(`${paths(runtime).entries}/corrupt.json`, "{");
  assert.equal(await readDocument(runtime, "corrupt"), null);
  assert.equal(await hasStoredEntry(runtime, "corrupt"), false);

  const future = serializeDocument({ ...doc, id: "future", format: "walkthrough/v2" });
  await runtime.writeFile(`${paths(runtime).entries}/future.json`, future);
  assert.equal(await readDocument(runtime, "future"), null);
  assert.equal(await hasStoredEntry(runtime, "future"), false);

  const invalid = makeDoc("invalid");
  invalid.task = { from: "own", label: "Your task", short: "Fix a", key: "k", text: "secret" };
  await assert.rejects(() => writeDocument(runtime, invalid));
  assert.equal(await runtime.stat(`${paths(runtime).entries}/invalid.json`), null);
});

test("evictDocuments keeps newest by count and deletes evicted comments", async (t) => {
  const { runtime, clock, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  for (const [index, id] of ["doc-a", "doc-b", "doc-c"].entries()) {
    await writeDocument(runtime, makeDoc(id));
    clock.advance(1000);
    await runtime.touch(`${paths(runtime).entries}/${id}.json`);
    await createComment(runtime, id, { sk: "uncommitted", scope: "working", path: "a.txt", line: index + 1, kind: "+", text: `note ${id}`, author: "herdr" });
  }
  const evicted = await evictDocuments(runtime, { maxEntries: 2 });
  assert.deepEqual(evicted, ["doc-a"]);
  assert.equal(await readDocument(runtime, "doc-a"), null);
  assert.ok(await readDocument(runtime, "doc-b"));
  assert.ok(await readDocument(runtime, "doc-c"));
  assert.equal(await runtime.stat(`${paths(runtime).comments}/doc-a`), null);
  assert.equal((await listComments(runtime, "doc-b")).length, 1);
  assert.deepEqual(await runtime.readdir(paths(runtime).entries), ["doc-b.json", "doc-c.json"]);
});

test("evictDocuments enforces the total size cap, dropping least-recently-used first", async (t) => {
  const { runtime, clock, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  for (const id of ["doc-a", "doc-b", "doc-c"]) {
    await writeDocument(runtime, makeDoc(id));
    clock.advance(1000);
    await runtime.touch(`${paths(runtime).entries}/${id}.json`);
    await createComment(runtime, id, { sk: "uncommitted", scope: "working", path: "a.txt", line: 1, kind: "+", text: id, author: "herdr" });
  }
  const sizeB = (await runtime.stat(`${paths(runtime).entries}/doc-b.json`)).size;
  const sizeC = (await runtime.stat(`${paths(runtime).entries}/doc-c.json`)).size;
  const evicted = await evictDocuments(runtime, { maxBytes: sizeB + sizeC });
  assert.deepEqual(evicted, ["doc-a"]);
  assert.ok(await readDocument(runtime, "doc-b"));
  assert.ok(await readDocument(runtime, "doc-c"));
  assert.equal(await runtime.stat(`${paths(runtime).comments}/doc-a`), null);

  const evictedAgain = await evictDocuments(runtime, { maxBytes: sizeC });
  assert.deepEqual(evictedAgain, ["doc-b"]);
  assert.ok(await readDocument(runtime, "doc-c"));
  assert.equal(await runtime.stat(`${paths(runtime).comments}/doc-b`), null);
  assert.equal(MAX_ENTRY_BYTES, 256 * 1024 * 1024);
  assert.equal(MAX_ENTRIES, 200);
});

test("concurrent waiters reclaiming one stale lock do not overlap their critical sections", async (t) => {
  const { runtime, clock, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  const stale = `${paths(runtime).locks}/stale-race`;
  assert.equal(await runtime.mkdir(stale), true);
  clock.advance(LOCK_STALE_MS + 5000);

  const events = [];
  let active = 0;
  let peak = 0;
  const worker = (label) => withLock(
    runtime,
    "stale-race",
    async () => {
      active += 1;
      peak = Math.max(peak, active);
      events.push(`${label}-start`);
      await runtime.sleep(20);
      events.push(`${label}-end`);
      active -= 1;
    },
    { waitMs: 3000 },
  );
  await Promise.all([worker("a"), worker("b"), worker("c")]);
  assert.equal(peak, 1, `critical sections overlapped: ${events.join(", ")}`);
  assert.equal(events.length, 6);
  for (let i = 0; i < events.length; i += 2) {
    assert.match(events[i], /-start$/);
    assert.equal(events[i + 1], events[i].replace("-start", "-end"));
  }
  assert.deepEqual(await runtime.readdir(paths(runtime).locks), [], "no locks or claim directories remain");
});

test("saveRead merges concurrent writers under a per-repository lock", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  const top = "/synthetic/repo";
  await Promise.all([
    saveRead(runtime, top, { a: 1 }, ["a"]),
    saveRead(runtime, top, { b: 2 }, ["b"]),
  ]);
  assert.deepEqual(await loadRead(runtime, top), { a: 1, b: 2 });

  await saveRead(runtime, top, {}, ["a"]);
  assert.deepEqual(await loadRead(runtime, top), { b: 2 });

  await runtime.writeFile(`${paths(runtime).read}/${longHash(top)}.json`, "{");
  assert.deepEqual(await loadRead(runtime, top), {});
});

test("withLock reclaims a stale lock left by a dead process", async (t) => {
  const { runtime, clock, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  const stale = `${paths(runtime).locks}/stale-test`;
  await runtime.mkdirp(stale);
  clock.advance(LOCK_STALE_MS + 5000);
  assert.equal(await withLock(runtime, "stale-test", async () => "reclaimed"), "reclaimed");
  assert.equal(await runtime.stat(stale), null, "lock released after the callback");
  assert.equal(LOCK_STALE_MS, 10000);
});

test("withLock reclaims a stale lock whose reclaim claim was left by a killed process", async (t) => {
  const { runtime, clock, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  const lock = `${paths(runtime).locks}/wedged-test`;
  await runtime.mkdirp(lock);
  const claim = `${lock}.reclaim-${longHash(String((await runtime.stat(lock)).mtimeMs))}`;
  await runtime.mkdirp(claim);
  clock.advance(LOCK_STALE_MS + 5000);
  assert.equal(await withLock(runtime, "wedged-test", async () => "reclaimed", { waitMs: 0 }), "reclaimed");
  assert.equal(await runtime.stat(lock), null, "lock released after the callback");
  assert.equal(await runtime.stat(claim), null, "the stale claim is gone too");
});

test("a fresh reclaim claim still blocks a stale lock until it is itself stale", async (t) => {
  const { runtime, clock, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  const lock = `${paths(runtime).locks}/claimed-test`;
  await runtime.mkdirp(lock);
  const claim = `${lock}.reclaim-${longHash(String((await runtime.stat(lock)).mtimeMs))}`;
  clock.advance(LOCK_STALE_MS + 5000);
  await runtime.mkdirp(claim);
  await assert.rejects(
    () => withLock(runtime, "claimed-test", async () => "never", { waitMs: 0 }),
    (error) => /lock busy/.test(error.message),
  );
  assert.ok(await runtime.stat(lock), "the lock is not removed while a live claim holds it");
  clock.advance(LOCK_STALE_MS + 5000);
  assert.equal(await withLock(runtime, "claimed-test", async () => "reclaimed", { waitMs: 0 }), "reclaimed");
});

test("withLock rejects a fresh busy lock and releases after errors", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  const fresh = `${paths(runtime).locks}/fresh-test`;
  assert.equal(await runtime.mkdir(fresh), true);
  await assert.rejects(
    () => withLock(runtime, "fresh-test", async () => "never", { waitMs: 0 }),
    (error) => /lock/i.test(error.message),
  );
  assert.ok(await runtime.stat(fresh), "a lock we do not own is not removed");
  await runtime.remove(fresh);

  await assert.rejects(
    () => withLock(runtime, "throws", async () => { throw new Error("boom"); }),
    /boom/,
  );
  assert.equal(await runtime.stat(`${paths(runtime).locks}/throws`), null);
  assert.equal(LOCK_WAIT_MS, 5000);
});

test("readPreferences and writePreferences keep prompt preferences in the shared file", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  assert.equal(await readPreferences(runtime), "");
  await writePreferences(runtime, "Use short sentences.\n");
  assert.equal(await readPreferences(runtime), "Use short sentences.\n");
  assert.equal(await runtime.readFile(paths(runtime).preferences), "Use short sentences.\n");
});

test("defaultConfig has shared defaults and per-client Auto consent", () => {
  assert.deepEqual(defaultConfig(), {
    defaults: { language: null, backend: null, model: null },
    clients: {
      herdr: { autoLastTurn: true },
      claude: { autoLastTurn: false },
      codex: { autoLastTurn: false },
    },
  });
  assert.notEqual(defaultConfig(), defaultConfig());
});

test("setConfigValue writes dotted keys concurrently without clobbering", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  await Promise.all([
    setConfigValue(runtime, "defaults.language", "pl"),
    setConfigValue(runtime, "clients.claude.autoLastTurn", true),
  ]);
  const config = await loadConfig(runtime);
  assert.deepEqual(config, {
    defaults: { language: "pl", backend: null, model: null },
    clients: {
      herdr: { autoLastTurn: true },
      claude: { autoLastTurn: true },
      codex: { autoLastTurn: false },
    },
  });

  assert.equal((await setConfigValue(runtime, "defaults.model", "null")).defaults.model, null);
  assert.equal((await setConfigValue(runtime, "defaults.backend", "claude")).defaults.backend, "claude");
  assert.equal((await setConfigValue(runtime, "clients.codex.autoLastTurn", "false")).clients.codex.autoLastTurn, false);
  assert.equal((await setConfigValue(runtime, "clients.herdr.autoLastTurn", false)).clients.herdr.autoLastTurn, false);
  assert.equal((await setConfigValue(runtime, "clients.codex.autoLastTurn", "true")).clients.codex.autoLastTurn, true);

  const saved = defaultConfig();
  saved.defaults.language = "tr";
  await saveConfig(runtime, saved);
  assert.equal((await loadConfig(runtime)).defaults.language, "tr");

  await writeJson(runtime, paths(runtime).config, { defaults: { language: "de" } });
  const partial = await loadConfig(runtime);
  assert.equal(partial.defaults.language, "de");
  assert.equal(partial.defaults.backend, null);
  assert.deepEqual(partial.clients, defaultConfig().clients);

  await runtime.writeFile(paths(runtime).config, "{");
  assert.deepEqual(await loadConfig(runtime), defaultConfig());
});

test("setConfigValue rejects unknown keys and invalid values", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  for (const key of ["", "defaults", "defaults.nope", "clients.codex.model", "clients.other.autoLastTurn", "other"]) {
    await assert.rejects(() => setConfigValue(runtime, key, "x"), /key|config/i, key);
  }
  for (const [key, value] of [
    ["defaults.language", 42],
    ["defaults.model", {}],
    ["defaults.backend", true],
    ["defaults.language", ""],
    ["clients.herdr.autoLastTurn", "yes"],
    ["clients.claude.autoLastTurn", 1],
    ["clients.codex.autoLastTurn", null],
  ]) {
    await assert.rejects(() => setConfigValue(runtime, key, value), /value|invalid/i, `${key}=${String(value)}`);
  }
  assert.deepEqual(await loadConfig(runtime), defaultConfig());
});

test("autoConsent and resolveDefault follow precedence rules", () => {
  const config = {
    defaults: { language: null, backend: null, model: null },
    clients: {
      herdr: { autoLastTurn: false },
      claude: { autoLastTurn: true },
      codex: { autoLastTurn: false },
    },
  };
  assert.equal(autoConsent({ config, client: "herdr", local: true }), true);
  assert.equal(autoConsent({ config, client: "claude", local: false }), false);
  assert.equal(autoConsent({ config, client: "claude" }), true);
  assert.equal(autoConsent({ config, client: "codex" }), false);
  assert.equal(autoConsent({ config, client: "herdr" }), false);
  assert.equal(autoConsent({ client: "herdr" }), true);
  assert.equal(autoConsent({ client: "claude" }), false);
  assert.equal(autoConsent({ client: "codex" }), false);
  assert.equal(autoConsent({ config: {}, client: "herdr", local: undefined }), true);
  assert.equal(autoConsent({ config: {}, client: "codex" }), false);

  assert.equal(resolveDefault({ local: "pl", shared: "tr", fallback: "en" }), "pl");
  assert.equal(resolveDefault({ local: null, shared: "tr", fallback: "en" }), "tr");
  assert.equal(resolveDefault({ local: undefined, shared: null, fallback: "en" }), "en");
  assert.equal(resolveDefault({ local: false, shared: "x", fallback: "y" }), false);
  assert.equal(resolveDefault({ local: undefined, shared: "", fallback: "y" }), "");
  assert.equal(resolveDefault({ local: 0, shared: 1, fallback: 2 }), 0);
});

test("readPointer/writePointer persist the pointer atomically and ignore corrupt files", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  const place = placeKey("/synthetic/repo", "uncommitted");
  assert.equal(await readPointer(runtime, place), null);
  await writePointer(runtime, place, { key: "doc-1", top: "/synthetic/repo", source: "uncommitted" });
  assert.deepEqual(await readPointer(runtime, place), { key: "doc-1", top: "/synthetic/repo", source: "uncommitted" });
  await runtime.writeFile(`${paths(runtime).pointers}/${place}.json`, "{");
  assert.equal(await readPointer(runtime, place), null);
});

test("findStoredWalkthrough: exact v1 hit touches once and updates the pointer", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  const top = "/synthetic/repo";
  const doc = makeDoc("exact-key");
  await writeDocument(runtime, doc);
  const place = placeKey(top, "uncommitted");
  await writePointer(runtime, place, { key: "older-key", top, source: "uncommitted" });

  let calls = 0;
  const originalTouch = runtime.touch;
  runtime.touch = async (path) => { calls++; return originalTouch(path); };

  const found = await findStoredWalkthrough(runtime, {
    top,
    sourceKey: "uncommitted",
    key: "exact-key",
    diff: digest,
    sourceMeta,
  });
  assert.equal(found.exact, true);
  assert.deepEqual(found.doc, doc);
  assert.deepEqual(found.entry, documentEntry(doc));
  assert.deepEqual(await readPointer(runtime, place), { key: "exact-key", top, source: "uncommitted" });

  await findStoredWalkthrough(runtime, {
    top,
    sourceKey: "uncommitted",
    key: "exact-key",
    diff: digest,
    sourceMeta,
  });
  assert.equal(calls, 1, "rapid reads are coalesced");
  const later = runtime.now() + 61_000;
  runtime.now = () => later;
  await touchDocument(runtime, doc.id);
  assert.equal(calls, 2);
});

test("findStoredWalkthrough: exact legacy hit upgrades atomically to a valid v1 document", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  const top = "/synthetic/repo";
  const key = "legacy-exact";
  const entry = legacyEntry(key);
  const legacyBytes = JSON.stringify(entry);
  await runtime.writeFile(`${paths(runtime).entries}/${key}.json`, legacyBytes);

  const found = await findStoredWalkthrough(runtime, {
    top,
    sourceKey: "uncommitted",
    key,
    diff: digest,
    sourceMeta,
    now: 1_800_000_000_000,
  });
  assert.equal(found.exact, true);
  assert.equal(found.doc.format, "walkthrough/v1");
  assert.equal(found.doc.id, key);
  assert.equal(found.doc.createdAt, new Date(entry.generatedAt).toISOString());
  assert.equal(found.doc.generator.tool, "herdr");
  assert.deepEqual(found.entry, documentEntry(found.doc));
  const storedText = await runtime.readFile(`${paths(runtime).entries}/${key}.json`);
  assert.doesNotMatch(storedText, /secret task|secret context/);
  assert.equal(parseDocument(storedText).ok, true);
  assert.deepEqual(await readDocument(runtime, key), found.doc);
  assert.deepEqual(await readPointer(runtime, placeKey(top, "uncommitted")), { key, top, source: "uncommitted" });
  assert.deepEqual(await runtime.readdir(paths(runtime).entries), [`${key}.json`], "upgrade leaves no temp files");
});

test("findStoredWalkthrough: pointer-only legacy returns an in-memory outdated document without writing", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  const top = "/synthetic/repo";
  const pointerKey = "legacy-pointer";
  const entry = legacyEntry(pointerKey);
  const legacyBytes = JSON.stringify(entry);
  await runtime.writeFile(`${paths(runtime).entries}/${pointerKey}.json`, legacyBytes);
  await writePointer(runtime, placeKey(top, "uncommitted"), { key: pointerKey, top, source: "uncommitted" });

  const missingId = digest.idByAlias.h2;
  const staleDiff = {
    ...digest,
    files: digest.files.map((file) => ({ ...file, hunks: file.hunks.filter((hunk) => hunk.id !== missingId) })),
    hunkCount: digest.hunkCount - 1,
  };
  const strict = documentFromLegacy(entry, staleDiff, sourceMeta, entry.generatedAt);
  assert.equal(validateDocument(strict).ok, false, "strict validation rejects a missing hunk reference");
  assert.equal(validateDocument(strict, { allowOutdated: true }).ok, true);

  const found = await findStoredWalkthrough(runtime, {
    top,
    sourceKey: "uncommitted",
    key: "some-new-key",
    diff: staleDiff,
    sourceMeta,
  });
  assert.ok(found);
  assert.equal(found.exact, false);
  assert.equal(found.doc.id, pointerKey);
  assert.equal(found.doc.format, "walkthrough/v1");
  assert.equal(validateDocument(found.doc, { allowOutdated: true }).ok, true);
  assert.equal(await runtime.readFile(`${paths(runtime).entries}/${pointerKey}.json`), legacyBytes, "entry stays legacy on disk");
  assert.equal(await runtime.stat(`${paths(runtime).entries}/some-new-key.json`), null);
});

test("findStoredWalkthrough: pointer-only v1 document is returned non-exact", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  const top = "/synthetic/repo";
  const doc = makeDoc("last-shown");
  await writeDocument(runtime, doc);
  await writePointer(runtime, placeKey(top, "uncommitted"), { key: "last-shown", top, source: "uncommitted" });
  const found = await findStoredWalkthrough(runtime, {
    top,
    sourceKey: "uncommitted",
    key: "not-stored",
    diff: digest,
    sourceMeta,
  });
  assert.equal(found.exact, false);
  assert.deepEqual(found.doc, doc);
  assert.deepEqual(found.entry, documentEntry(doc));
});

test("findStoredWalkthrough ignores malformed, future-version and strict-invalid legacy files", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  const top = "/synthetic/repo";

  await runtime.writeFile(`${paths(runtime).entries}/malformed.json`, "{");
  const malformed = await findStoredWalkthrough(runtime, {
    top, sourceKey: "uncommitted", key: "malformed", diff: digest, sourceMeta,
  });
  assert.equal(malformed, null);

  const future = serializeDocument({ ...makeDoc("future"), format: "walkthrough/v2" });
  await runtime.writeFile(`${paths(runtime).entries}/future.json`, future);
  const futureFound = await findStoredWalkthrough(runtime, {
    top, sourceKey: "uncommitted", key: "future", diff: digest, sourceMeta,
  });
  assert.equal(futureFound, null);
  assert.equal(await runtime.readFile(`${paths(runtime).entries}/future.json`), future);

  // Exact legacy whose refs do not resolve against the given diff must not be upgraded.
  const brokenKey = "legacy-broken";
  const brokenEntry = legacyEntry(brokenKey);
  const brokenBytes = JSON.stringify(brokenEntry);
  const missingId = digest.idByAlias.h2;
  const staleDiff = {
    ...digest,
    files: digest.files.map((file) => ({ ...file, hunks: file.hunks.filter((hunk) => hunk.id !== missingId) })),
  };
  await runtime.writeFile(`${paths(runtime).entries}/${brokenKey}.json`, brokenBytes);
  const broken = await findStoredWalkthrough(runtime, {
    top, sourceKey: "uncommitted", key: brokenKey, diff: staleDiff, sourceMeta,
  });
  assert.equal(broken, null);
  assert.equal(await runtime.readFile(`${paths(runtime).entries}/${brokenKey}.json`), brokenBytes);

  assert.equal(await findStoredWalkthrough(runtime, {
    top, sourceKey: "uncommitted", key: "missing", diff: digest, sourceMeta,
  }), null);
});

test("invalid document ids cannot redirect writes or delete unrelated comments", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  await initState(runtime);
  for (const id of ["..", ".", "../config", "a/b", "a\\b"]) {
    await assert.rejects(writeDocument(runtime, makeDoc(id)), /invalid walkthrough document/);
    await assert.rejects(createComment(runtime, id, { text: "no" }), /invalid document id/);
  }
  await createComment(runtime, "keep", { text: "keep" });
  await runtime.writeFile(`${paths(runtime).entries}/...json`, "{}");
  await evictDocuments(runtime, { maxEntries: 0 });
  assert.equal((await listComments(runtime, "keep")).length, 1);
});

test("a fixed clock still bounds lock waits", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime({ now: 1700000000000 });
  t.after(cleanup);
  await runtime.mkdirp(`${paths(runtime).locks}/held`);
  let sleeps = 0;
  runtime.sleep = async () => assert.ok(++sleeps <= 2);
  await assert.rejects(withLock(runtime, "held", () => {}, { waitMs: 50 }), /lock busy/);
  assert.equal(sleeps, 2);
});

test("startup retries errors, reclaims abandoned staging, and shares a successful migration", async (t) => {
  const { runtime, cleanup, clock } = await makeTempRuntime();
  t.after(cleanup);
  const p = paths(runtime);
  await runtime.writeFile(`${legacyDir(runtime)}/entries/old.json`, "legacy");
  await runtime.writeFile(`${p.locks}/migration/copy.tmp-abandoned`, "partial");
  clock.advance(130_000);
  const copy = runtime.copyFile;
  let attempts = 0;
  runtime.copyFile = async (...args) => {
    if (++attempts === 1) throw new Error("interrupted");
    return copy(...args);
  };
  await assert.rejects(ensureState(runtime), /interrupted/);
  await Promise.all([ensureState(runtime), ensureState(runtime)]);
  assert.equal(attempts, 2);
  assert.deepEqual(await runtime.readdir(p.locks), []);
  assert.equal(await runtime.readFile(`${p.entries}/old.json`), "legacy");
  runtime.mkdirp = async () => assert.fail("unexpected reinitialization");
  await ensureState(runtime);
});
