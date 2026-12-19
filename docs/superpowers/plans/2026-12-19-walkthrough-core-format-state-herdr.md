# Walkthrough Core, Format, Shared State and Herdr Parity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extract the platform-independent walkthrough logic into a reusable core package, define and validate the `walkthrough/v1` document format, move persistent state to the shared local store (`~/.walkthrough`), and keep the existing Herdr mod working on the new core with byte-identical Claude/pi generation.

**Architecture:** `packages/core` owns all pure logic plus state/generation/capture modules written against an injected `Runtime`. The Herdr mod keeps its gpui UI and thin host adapter; `scripts/sync-core.mjs` vendors core files into `mods/walkthrough/vendor/core`. Documents are self-contained v1 JSON with an embedded diff snapshot; shared local state stores documents, pointers, read marks, comments, preferences, config and turns. Existing legacy data is copied once and legacy entries are adopted lazily.

**Tech Stack:** Pure ESM JavaScript with JSDoc, Node >= 20 test runner, no runtime dependencies, JSON Schema Draft 2020-12, sh/git for hooks and snapshots.

**Spec:** `docs/superpowers/specs/2026-12-19-walkthrough-multi-client-format-design.md`

## Global Constraints

- Pure ESM JavaScript with JSDoc; no runtime dependencies; Node >= 20. `packages/core/src` has zero imports from `node:*`, `herdr`, `gpui-base`, `gpui-kit`, or mod-local modules; all host effects go through the injected `Runtime`.
- Canonical data directory is `~/.walkthrough`, overridable with `WALKTHROUGH_HOME`. Legacy `~/.herdr/walkthrough` is copied, never moved or deleted.
- Turn snapshots must never touch the repository's index, refs or object store.
- Portable documents use `format: "walkthrough/v1"`; `id` is the existing opaque cache key; task metadata never contains `text` or `context`; `source` never contains `repo.top` or a home-directory path.
- State writes are atomic temp-file-plus-rename. Locks are exclusive directories with a 10 second stale timeout; read marks use a per-repository lock and `mergeRead`.
- Keep newest 200 documents and at most 256 MiB total; comments for an evicted document are removed with it.
- Auto consent defaults: Herdr `true`, Claude `false`, Codex `false`; enabling one client never changes another. `preferences.md` is prompt-only. Herdr's existing `walkthrough.prefs` is Herdr-only and is not migrated.
- Claude/pi prompts, schema, normalization, cache keys and job scripts stay byte-identical in this plan. Do not add a Codex backend here; Codex invocation flags must wait for the Phase 0 spike.
- `mods/walkthrough/vendor/core` must match `packages/core/src` byte-for-byte; no drift is allowed.
- Version stays `0.11.0` in this phase. Rollout bump to `0.12.0` belongs to a later plan.
- Tests must not call real models, network, GitHub, or the user's home directory; use temp directories, fake binaries and fake `gh`.

## Review Focus

- **Legacy and forward-version documents:** a 0.11 legacy entry, a malformed entry file, or a future `walkthrough/v2` must not crash a reader; validation/parse errors are explicit, exact legacy hits upgrade atomically, non-exact hits stay readable in memory without overwriting. Owning task adds `test/format.test.js` and `test/state.test.js` coverage.
- **Concurrent writers:** two clients adding read marks/comments/config keys or starting the same generation slot must not clobber each other or corrupt JSON. Owning task adds concurrent `saveRead`, concurrent `createComment`, concurrent `setConfigValue`, and slot-lock tests.
- **Stale locks and interrupted writes:** a lock left by a dead process is reclaimed after the stale timeout, a fresh lock times out with a clear error, and no temporary files remain after writes or failed claims. Owning task adds stale-lock, timeout and atomic-write tests.
- **Metadata privacy and prompt materiality:** task text/context, absolute repo paths and home paths must never appear in a document's `task`, `source` or `generator`; task text stays material in the prompt and never becomes instructions. Owning task adds format privacy tests plus existing prompt parity assertions.
- **Offline overlay and line shape:** a document must render outdated steps and Not covered offline without the repository, and diff lines must work both as raw strings from `parseDiff` and as documented `{kind, number, text}` objects. Owning task updates `numberLines` tests and overlay-on-document tests.

---

### Task 1: Phase 0 runtime capability spikes

**Files:**
- Create: `docs/superpowers/spikes/2026-12-19-client-runtime-spikes.md`

**Interfaces:**
- Consumes: nothing.
- Produces: recorded findings for later Claude/Codex plans; this task does not change product code.

- [ ] **Step 1: Record installed client versions and help text**

Run and record exact version/help output for `claude --version`, `claude plugin --help`, `claude plugin validate --help`, `codex --version`, `codex plugin --help`, `codex plugin marketplace --help`, and `codex exec --help`. Note any command unavailable in the check as `unavailable (command: ...)` rather than guessing flags.

- [ ] **Step 2: Validate a temp Claude mod/plugin skeleton**

In a temp directory outside the repo, create a minimal `.claude-plugin/plugin.json` with a mod whose `hooks/register.js` exports `register(on)`, plus a `/walkthrough` command and a draw-pane handler. Run `claude plugin validate <tempdir>`. Record the exact manifest/mod registration API, whether Node built-ins/global `process` are available, and whether mod drawing works in terminal CLI and `claude -p` as documented. If validation or runtime testing is unavailable, record the documented API and the missing verification command.

- [ ] **Step 3: Spike Codex plugin layout and isolated headless invocation**

Create a temp `.codex-plugin/plugin.json` + `skills/walkthrough/SKILL.md`; run the available Codex plugin validation/marketplace help commands and record the accepted layout and whether hooks are default-off. For headless generation, capture only flags visible in `codex exec --help` that prevent tools/session reuse and provide structured output/cost; do not invent flags. Conclude `codex backend safe: yes/no` with exact argv or the reason it cannot ship yet.

- [ ] **Step 4: Verify turn-script environment assumptions**

Confirm with `git log -1` or shell inspection that `hooks/turn.sh` uses only POSIX `sh` and git commands, and note the exact place where `WALKTHROUGH_HOME` must replace the legacy base/cleanup path. No code change in this task.

- [ ] **Step 5: Commit the spike record**

```bash
git add docs/superpowers/spikes/2026-12-19-client-runtime-spikes.md
git commit -m "docs: record Claude and Codex runtime capability spikes"
```

---

### Task 2: Extract `packages/core`, add sync script and freeze parity

**Files:**
- Create: `packages/core/package.json`
- Move: `mods/walkthrough/lib/*.js` and `mods/walkthrough/lib/opencode-prompts.py` -> `packages/core/src/`
- Create: `scripts/sync-core.mjs`
- Modify: `package.json` (add `sync` script; `test` remains `node --test test/*.test.js`)
- Modify: all `test/*.test.js` imports from `../mods/walkthrough/lib/` to `../packages/core/src/`
- Modify: `mods/walkthrough/view.js`, `turnview.js`, `blueprint-view.js`, `diagram-view.js`, `contracts-view.js`, `ui.js`, `engine.js` imports from `./lib/` to `./vendor/core/` (or `../vendor/core/` as appropriate)
- Create: `mods/walkthrough/vendor/core/` (generated by sync)
- Create: `test/core-parity.test.js`
- Create: `test/core-contract.test.js`
- Modify: `test/version.test.js`

**Interfaces:**
- Consumes: existing `mods/walkthrough/lib/*` exports unchanged.
- Produces: `packages/core/package.json` with `{ "name": "@walkthrough/core", "version": "0.11.0", "private": true, "type": "module", "main": "src/walkthrough.js", "exports": { "./*": "./src/*" } }`.
- Produces: `node scripts/sync-core.mjs [--check]`; copies all files from `packages/core/src` to `mods/walkthrough/vendor/core`, cleaning stale files; `--check` exits `1` with the drifted file paths if bytes differ.

- [ ] **Step 1: Write core contract and parity tests first**

`test/core-contract.test.js` scans every file in `packages/core/src` and asserts none matches `/from\s+["'](node:|herdr|gpui-base|gpui-kit|\.\.\/mods|\/)/`; run `node scripts/sync-core.mjs --check` with `spawnSync` and assert status `0`.

`test/core-parity.test.js` uses this fixture patch under scope `working`:

```text
diff --git a/src/add.js b/src/add.js
index 1111111..2222222 100644
--- a/src/add.js
+++ b/src/add.js
@@ -1,3 +1,7 @@ function add(a, b) {
   const sum = a + b;
+  if (Number.isNaN(sum)) {
+    throw new Error("bad input");
+  }
   return sum;
 }
diff --git a/src/new.js b/src/new.js
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/new.js
@@ -0,0 +1,2 @@
+export const name = "new";
+export const ready = true;
```

Assert SHA-256 of `buildDigest([{ scope: "working", patch }])` outputs and prompt/schema/cache/job constants equal:

```js
assert.equal(sha(digest.text), "80e8d4ddd926e6ea56e1b60163ea759e932c580763b579ea0767bb0d5f3b8c0c");
assert.equal(sha(prompt.prompt), "4df1052438ba4def1c4eb3d81ada8361a4405097a2f4b4a9882fb50f0343673d");
assert.equal(sha(prompt.system), "9d238dd47fe0ff741c0b7161f1f58c79373a43f2868595a5876028665256b356");
assert.equal(sha(JSON.stringify(schemaFor(false))), "7f437f45fc9bb8af83c633a878bfc470e6ae63fc63e8c81fe2af1aebcbd7e15e");
assert.equal(sha(JSON.stringify(schemaFor(true))), "1fda8843d13c7742176f1a1ec6be0542f9d66716e427e240f58aa6fad1df2803");
assert.equal(cacheKey({ top: "/repo", files: digest.files, source: "uncommitted", model: "haiku", language: "en", preferences: "", task: "" }), "040c1ebcac89d20ae975b325abfd");
assert.equal(sha(jobScript("claude")), "b5b8abee5c9e7c2b10fb720f66f026f65e12417260c8b3ea8a8955001c58e5a8");
assert.equal(sha(jobScript("pi")), "61984adeffa11e7780c38510a31454e7c29437b4b45ac31804c5914915b02d2d");
```

`prompt` is `buildPrompt({ digest: digest.text, fileCount: digest.fileCount, hunkCount: digest.hunkCount, what: "Uncommitted changes", language: "en" })`. Import modules from `../packages/core/src/`.

- [ ] **Step 2: Run the new tests to verify they fail**

Run: `node --test test/core-contract.test.js test/core-parity.test.js -v`
Expected: FAIL with missing `packages/core/src` modules and missing `scripts/sync-core.mjs`.

- [ ] **Step 3: Move the library and update imports**

Use `git mv mods/walkthrough/lib packages/core/src` after creating `packages/core/package.json`; delete the moved `packages/core/src/package.json` if git created one (do not move git metadata). Update every test import path and every mod import path as listed in Files. Add `scripts/sync-core.mjs` using Node fs/promises; support `--check`; copy `.js` and `.py` files preserving directory structure. Add `"sync": "node scripts/sync-core.mjs"` to root `package.json`. Run `npm run sync`. Update `test/version.test.js` to import `../packages/core/src/update.js` and also assert `packages/core/package.json` version equals root `package.json` version and `mods/walkthrough/mod.json` version.

- [ ] **Step 4: Run the full test suite**

Run: `npm test`
Expected: PASS, including `core-contract`, `core-parity`, `version`, and `upstream-integration`.

- [ ] **Step 5: Commit**

```bash
git add -A packages scripts mods test package.json docs/superpowers/plans
git commit -m "refactor: extract reusable core and sync it into the Herdr mod"
```

---

### Task 3: Define, validate and document `walkthrough/v1`

**Files:**
- Create: `packages/core/src/format.js`
- Modify: `packages/core/src/hunks.js` (`numberLines` accepts raw strings or snapshot line objects)
- Create: `schemas/walkthrough.v1.schema.json`
- Create: `docs/walkthrough-format-v1.md`
- Create: `test/fixtures/walkthrough-v1.json`
- Create: `test/format.test.js`
- Run `npm run sync`

**Interfaces:**
- Consumes: `parseDiff`/`numberLines` from `./hunks.js`, `normalize`/`overlay` from `./walkthrough.js`, `sourceKey`/`describe` from `./sources.js`.
- Produces from `packages/core/src/format.js`:
  - `FORMAT = "walkthrough/v1"`
  - `snapshotDiff(diff) -> { files, unread, generatedPaths, hunkCount, fileCount }`, where each hunk line is `numberLines(hunk)` output `{kind, number?, text}`.
  - `buildDocument({ id, createdAt = new Date().toISOString(), generator, source, task = null, diff, walkthrough, before = [], cost = null }) -> Document`
  - `serializeDocument(doc) -> string` (`JSON.stringify(doc)`)
  - `parseDocument(text) -> { ok, errors, doc }` (never throws; unknown major version error contains `"update your client"`; preserves unknown additive top-level fields untouched)
  - `validateDocument(value, { allowOutdated = false } = {}) -> { ok, errors }`
  - `documentEntry(doc) -> { version: 1, key: doc.id, id: doc.id, model: doc.generator.model, language: doc.generator.language, backend: doc.generator.backend, generatedAt: Date.parse(doc.createdAt), cost: doc.cost, task: doc.task, before: doc.before, walkthrough: doc.walkthrough }`
  - `documentFromLegacy(entry, diff, sourceMeta, createdAt) -> Document` (uses `snapshotDiff(diff)`, strips task `text`/`context`, maps `modelOf(entry.model).backend`, `tool: "herdr"`, `version: entry.version ?? 1`; if `entry.model` is unknown use `modelOf(entry.model)` fallback).

**Document invariants for `validateDocument`:** required top-level fields are `format`, `id`, `createdAt`, `generator` (`tool`, `version`, `backend`, `model`, `language`, `promptVersion`), `source` (`kind`, `key`, `label`, `repoName`, `base`, `head`), `task` (null or metadata `{from,label,short,key}` with no `text` or `context`), `diff` (`files`, `unread`, `generatedPaths`, `hunkCount`, `fileCount`), `walkthrough`, `before`, `cost`. Every referenced hunk id in `walkthrough.parts[].steps[].hunkIds`, `asks[].hunkIds`, `contracts[].changes[].hunkIds` and `recap.architecture.components[].hunkIds` resolves to a hunk in `diff.files` unless `allowOutdated` is true; a hunk id may appear in at most one step; `before` may contain old ids not in the snapshot; every line object has `kind` in `[" ","+","-","meta"]`, optional numeric `number`, string `text`.

- [ ] **Step 1: Write the failing format tests**

Write `test/format.test.js` using a normalized walkthrough built from a small `buildDigest` fixture. Assert:

```js
const doc = buildDocument({ id: "doc-1", generator: { tool: "test", version: "0.11.0", backend: "claude", model: "haiku", language: "en", promptVersion: 3 }, source: { kind: "uncommitted", key: "uncommitted", label: "Uncommitted local changes.", repoName: "repo", base: null, head: null }, task: { from: "own", label: "Your task", short: "Fix a", key: "tk", text: "secret task", context: "secret context" }, diff, walkthrough, before: ["old:missing"], cost: 0.002 });
assert.equal(doc.format, "walkthrough/v1");
assert.deepEqual(doc.task, { from: "own", label: "Your task", short: "Fix a", key: "tk" });
assert.deepEqual(doc.diff.files[0].hunks[0].lines[0], { kind: " ", number: 1, text: "one" });
assert.equal(validateDocument(doc).ok, true);
assert.equal(validateDocument({ ...doc, format: "walkthrough/v2" }).ok, false);
assert.equal(parseDocument(JSON.stringify({ ...doc, format: "walkthrough/v2" })).ok, false);
assert.match(parseDocument(JSON.stringify({ ...doc, format: "walkthrough/v2" })).errors.join(" "), /update your client/);
assert.equal(validateDocument({ ...doc, task: { ...doc.task, text: "leak" } }).ok, false);
assert.equal(validateDocument({ ...doc, walkthrough: { ...walkthrough, parts: [...walkthrough.parts, walkthrough.parts[0]] } }).ok, false);
```

Add tests for malformed JSON (`parseDocument("{")` returns `ok:false` and no throw), unknown additive field preservation, document roundtrip, schema fixture acceptance, and legacy stale overlay:

```js
const stale = documentFromLegacy({ key: "legacy", model: "haiku", language: "en", generatedAt: 1, walkthrough: walkthroughWithMissingHunk, before: [] }, diffWithoutThatHunk, sourceMeta, "2026-01-01T00:00:00.000Z");
assert.equal(validateDocument(stale).ok, false);
assert.equal(validateDocument(stale, { allowOutdated: true }).ok, true);
```

Also test `numberLines` on both raw string lines and already-numbered objects, and overlay of `doc.walkthrough` against `doc.diff.files` with no repo.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/format.test.js -v`
Expected: FAIL with module/format export not found.

- [ ] **Step 3: Implement format, schema, docs and fixture**

Implement `format.js` with the interfaces above. Update `numberLines` so it accepts `string | {kind,number?,text}` and returns fresh objects. Create Draft 2020-12 schema at `schemas/walkthrough.v1.schema.json` whose `properties.format.const` is `"walkthrough/v1"` and whose top-level `required` matches the validator. Create `docs/walkthrough-format-v1.md` describing fields, invariants, versioning/additive-field rule, task privacy, source privacy, and legacy overlay exception. Create `test/fixtures/walkthrough-v1.json` as a checked valid example and add a test that it satisfies both the validator and the schema's top-level/const requirements. Run `npm run sync`.

- [ ] **Step 4: Run format and parity tests**

Run: `node --test test/format.test.js test/core-parity.test.js test/core-contract.test.js -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/format.js packages/core/src/hunks.js schemas/walkthrough.v1.schema.json docs/walkthrough-format-v1.md test/fixtures/walkthrough-v1.json test/format.test.js mods/walkthrough/vendor/core
git commit -m "feat: add walkthrough/v1 format, validator, schema and docs"
```

---

### Task 4: Shared runtime, state, comments, config and legacy migration

**Files:**
- Create: `packages/core/src/runtime.js`
- Create: `packages/core/src/state.js`
- Create: `packages/core/src/comment-store.js`
- Create: `test/helpers/temp-runtime.js`
- Create: `test/state.test.js`
- Create: `test/comments.test.js`
- Run `npm run sync`

**Interfaces:**
- Consumes: `format.js` (`parseDocument`, `validateDocument`, `documentFromLegacy`, `documentEntry`), `read.js` (`mergeRead`), `hash.js` (`longHash`), `update.js` (`VERSION`).
- Produces `Runtime` contract (JSDoc typedef in `runtime.js`): `exec(program, args, opts?) -> Promise<{code, stdout, stderr}>`; `readFile(path) -> Promise<string|null>`; `writeFile(path, text) -> Promise<void>`; `copyFile(from, to) -> Promise<void>`; `mkdir(path) -> Promise<boolean>` (exclusive); `mkdirp(path) -> Promise<void>`; `remove(path) -> Promise<void>`; `rename(from, to) -> Promise<void>`; `readdir(path) -> Promise<string[]|null>`; `stat(path) -> Promise<{mtimeMs,size,isDirectory}|null>`; `touch(path) -> Promise<void>`; `home() -> string`; `env(name) -> string|undefined`; `now() -> number`; `sleep(ms) -> Promise<void>`; `notify({title, body, level?}) -> void`.
- Produces `runtime.js`: `dataDir(runtime)`, `legacyDir(runtime)`, `paths(runtime) -> {data, entries, pointers, jobs, turns, recorders, read, comments, locks, failed, preferences, config, marker}`, `readJson(runtime, path)`, `writeJson(runtime, path, value)`, `copyTree(runtime, from, to, {overwrite=false}?)`, `removeTree(runtime, path)`.
- Produces `state.js`:
  - constants `MAX_ENTRIES = 200`, `MAX_ENTRY_BYTES = 256 * 1024 * 1024`, `LOCK_STALE_MS = 10_000`, `LOCK_WAIT_MS = 5_000`
  - `initState(runtime) -> Promise<{dir, migrated}>`
  - `withLock(runtime, name, fn, {waitMs=5000, staleMs=10000}={})`
  - `readDocument(runtime, id) -> Document|null`, `writeDocument(runtime, doc) -> Document`, `hasStoredEntry(runtime, key) -> boolean`, `touchDocument(runtime, id)`
  - `evictDocuments(runtime, {maxEntries=200, maxBytes=256*1024*1024}={}) -> Promise<string[]>` (returns evicted ids)
  - `readPointer(runtime, place)`, `writePointer(runtime, place, pointer)`
  - `findStoredWalkthrough(runtime, { top, sourceKey, key, diff, sourceMeta, now=runtime.now() }) -> Promise<{doc, entry, exact}|null>`
  - `loadRead(runtime, top)`, `saveRead(runtime, top, mine, keys) -> Promise<Record<string,number>>`
  - `readPreferences(runtime) -> Promise<string>`, `writePreferences(runtime, text) -> Promise<void>`
  - `defaultConfig()`, `loadConfig(runtime)`, `saveConfig(runtime, config)`, `setConfigValue(runtime, key, value) -> Promise<Config>`
  - `autoConsent({ config, client, local }) -> boolean`, `resolveDefault({ local, shared, fallback })`
- Produces `comment-store.js`: `listComments(runtime, docId)`, `createComment(runtime, docId, {sk, scope, path, line, kind, text, author})`, `editComment(runtime, docId, id, text)`, `deleteComment(runtime, docId, id)`, `deleteComments(runtime, docId)`. Stored comment shape: `{id, sk, scope, path, line, kind, text, author, createdAt, updatedAt}`; files at `<comments>/<docId>/<id>.json`.

**Behavior pinned by tests:** `defaultConfig()` returns `{defaults:{language:null,backend:null,model:null}, clients:{herdr:{autoLastTurn:true}, claude:{autoLastTurn:false}, codex:{autoLastTurn:false}}}`. `autoConsent` lets an explicit boolean `local` win, else the client's config value, else Herdr true / others false. `resolveDefault` uses local value when not null/undefined, else shared value when not null/undefined, else fallback. `setConfigValue` accepts dotted keys in `defaults.language`, `defaults.backend`, `defaults.model`, `clients.herdr.autoLastTurn`, `clients.claude.autoLastTurn`, `clients.codex.autoLastTurn`; booleans accept boolean or `"true"`/`"false"`; nullable keys accept null or `"null"`; other keys/values throw. Migration copies only `entries/`, `pointers/`, `read/`, `preferences.md`, `turns/` when marker is absent and legacy dir exists, skips existing destination files, never modifies legacy, writes marker `{from, at}`, and does nothing when marker exists. `findStoredWalkthrough`: exact v1 hit touches and updates pointer; exact legacy hit upgrades atomically to v1 if strict validation passes; pointer-only legacy returns in-memory doc with `allowOutdated: true` validation and no write; future/invalid files are ignored. `touch` updates mtime at most once per path per runtime session.

- [ ] **Step 1: Write temp-runtime test helper and failing state/comment tests**

`test/helpers/temp-runtime.js` exports `makeTempRuntime({now, env={}}={})` returning `{runtime, home, dirs, clock, cleanup}` implemented with Node fs/promises, `node:child_process` and temp directories. It must implement every Runtime method above; `runtime.now` uses `clock.now` (default `Date.now` with `clock.advance(ms)`), `runtime.sleep` uses `setTimeout`, `runtime.notify` pushes to `runtime.notifications`, and `runtime.env` checks the injected env map before `process.env`. `exec` never rejects for non-zero exit; spawn errors return `{code:127, stdout:"", stderr}` and use `env` overrides for PATH.

In `test/state.test.js` assert:

```js
const { runtime, home, cleanup } = await makeTempRuntime();
const { dir, migrated } = await initState(runtime);
assert.equal(dir, `${home}/.walkthrough`);
assert.equal(paths(runtime).entries, `${dir}/entries`);
assert.equal(await runtime.stat(paths(runtime).marker), null);
assert.equal(migrated, false);
```

Add seeded migration test (legacy entries/pointers/read/preferences/turns copied byte-identically; legacy `jobs`, `recorders`, `failed` not copied; legacy files still unchanged; marker exists; second `initState` `migrated:false` and destination edits preserved). Add document tests (write/read valid doc; corrupt entry yields `readDocument === null`; no temp files left in entries; no old field loss). Add eviction test with `maxEntries: 2` and a `maxBytes` test with 3 small documents (e.g. `maxBytes: 300`), asserting oldest removed, newest kept, evicted doc's comments directory removed, and evicted id list returned. Add read-mark concurrency test:

```js
await Promise.all([
  saveRead(runtime, top, { a: 1 }, ["a"]),
  saveRead(runtime, top, { b: 2 }, ["b"]),
]);
assert.deepEqual(await loadRead(runtime, top), { a: 1, b: 2 });
```

Add lock tests: stale lock directory with old mtime is reclaimed; fresh lock with `{waitMs:0}` rejects with an error mentioning `lock`; writing config concurrently with `Promise.all([setConfigValue("defaults.language","pl"), setConfigValue("clients.claude.autoLastTurn",true)])` preserves both. Add consent/default precedence tests and `setConfigValue` invalid key/value tests. Add legacy adoption tests using `buildDocument`/normalized fixture: exact legacy hit writes a valid document; non-exact pointer returns a document in memory while entry file bytes stay legacy; strict validation fails missing-ref legacy, `allowOutdated` passes.

In `test/comments.test.js` assert concurrent `Promise.all` of 10 `createComment` calls for one docId yields 10 files/list entries; another docId is isolated; `editComment` updates text and `updatedAt` while preserving id/createdAt/author; `deleteComment` removes file and missing id returns false; corrupt comment JSON is ignored by `listComments`; `deleteComments` removes the doc directory.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/state.test.js test/comments.test.js -v`
Expected: FAIL with missing core modules.

- [ ] **Step 3: Implement runtime, state and comment store**

Implement the interfaces above. `withLock` uses `mkdirp(locks)` then loops exclusive `mkdir(lockDir)`; on contention reads `stat(lockDir)`, removes it when `now - mtimeMs > staleMs`, sleeps 25ms, and throws `Error("lock busy: <name>")` after `waitMs`. `writeFile` in `temp-runtime` writes a temp sibling then renames. `writeDocument` validates strictly and writes `<entries>/<id>.json`; `evictDocuments` sorts `.json` files newest-first by mtime, drops beyond count or byte cap, and calls `deleteComments` for each evicted id. `addComment`-style same-spot replacement is not used by the store; creation always adds a new id, editing uses id. Run `npm run sync`.

- [ ] **Step 4: Run tests**

Run: `node --test test/state.test.js test/comments.test.js test/format.test.js test/core-contract.test.js -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/runtime.js packages/core/src/state.js packages/core/src/comment-store.js test/helpers/temp-runtime.js test/state.test.js test/comments.test.js mods/walkthrough/vendor/core
git commit -m "feat: add shared state, comments, config and legacy migration"
```

---

### Task 5: Core generation, change reading and turn capture

**Files:**
- Create: `packages/core/src/change.js`
- Create: `packages/core/src/generation.js`
- Create: `packages/core/src/capture.js`
- Create: `test/generation.test.js`
- Create: `test/capture.test.js`
- Run `npm run sync`

**Interfaces:**
- Consumes: Runtime, state (`initState`, `writeDocument`, `writePointer`, `evictDocuments`), format (`snapshotDiff`, `buildDocument`), `sources.js`, `digest.js`, `prompt.js`, `cache.js`, `job.js`, `walkthrough.js`, `turns.js`, `task.js`.
- Produces `change.js`:
  - `sourceMetaOf(repo, source, diff)` -> `{kind, key, label, repoName, base, head}` where `key=diff.sk ?? sourceKey(source)`, `label=diff.what ?? describe(source, repo)`, `repoName=repo.name ?? ""`, `base=source.base ?? null`, `head=source.head ?? source.hash ?? (source.kind === "branch" ? source.head ?? repo.branch ?? null : null)`; never includes `repo.top` or home path.
  - `readDiff(runtime, repo, source)` -> existing digest fields plus `unread`, `sk`, `what`, `sourceMeta`, with unread pseudo-files appended exactly as legacy.
- Produces `generation.js`:
  - `unseenFiles(diff)`, `preparePrompt(diff, {language, previous, preferences="", task=null})`, `promptChars(p)`, `fits(p)`, `keyFor(repo, diff, model, language, preferences="", task=null)`
  - `programOf(runtime, backend)`, `backendVersion(runtime, backend)`, `systemLocale(runtime)`
  - `jobDir(runtime, repo, sk)`, `jobOf(runtime, repo, sk)`, `startJob(runtime, repo, diff, {key, model, language, prompt, source, sourceMeta=diff.sourceMeta, auto=false, before=[], task=null, tool="walkthrough", version=VERSION})`
  - `alive(runtime, job)`, `finished(runtime, job)`, `cancelJob(runtime, job)`, `finishJob(runtime, job)`, `keepFailedJob(runtime, place, claimed)`
- Produces `capture.js`:
  - `turnsRoot(runtime)`, `turnsFolder(runtime, top)`, `startTurn(runtime, folder, top, {prompt, session=null, started=runtime.now()}={})`, `endTurn(runtime, top, turn, {interrupted=false}={})`, `claimRecorder(runtime, folder, owner)`, `listTurns(runtime, folder, ends={})`, `closeTurn(runtime, top, turn)`
- `startJob` writes `diff.json` (snapshot of the diff at start), `meta.json` (including `sourceMeta`, `generator`, `task` with raw task text/context only inside the transient job folder, `source`, `sk`, `top`, `key`, timestamps, deadline, `idByAlias`, `digestFiles`, `before`, `hunkCount`, `auto`), `system.txt`, `prompt.txt`, `schema.json`, `run.sh`, then launches detached as today under a slot lock `slot-${placeKey(top, sk)}`. `finishJob` atomically claims the job directory by rename, reads outcome, normalizes, builds and validates a v1 document with `generator`, `source: sourceMeta`, task metadata stripped to `{from,label,short,key}`, diff snapshot from `diff.json`, writes document and pointer atomically, evicts, removes claimed folder, and returns the document. A second finish returns `null`. Failed jobs move to `<data>/failed/<place>-<base36>` and error text appends the new path. `cancelJob` stops the run and removes the job folder.

- [ ] **Step 1: Write failing generation tests**

Create `test/generation.test.js`. Use `makeTempRuntime` with a fake `claude` executable in a temp `bin` directory prepended to `PATH`; the script ignores args and prints one JSON result:

```sh
#!/bin/sh
cat <<'JSON'
{"type":"result","subtype":"success","is_error":false,"result":"","structured_output":{"title":"Change a","summary":"One line changed.","recap":{"changes":[],"other":[],"architecture":{"description":"","mermaid":""}},"contracts":[],"parts":[{"title":"Work","blurb":"","steps":[{"title":"Edit a","text":"a changed from one to two.","hunks":["h1"],"weight":"key","notes":[]}]}],"skipped":[]},"total_cost_usd":0.002}
JSON
```

Make it executable. Build a one-hunk `digest` with `buildDigest` for path `a.txt` (scope `working`, old `one`, new `two`), set `diff = { ...digest, unread: [], sk: "uncommitted", what: "Uncommitted local changes." }`, `repo = { top: "/synthetic/repo", name: "repo", branch: "main" }`, `source = { kind: "uncommitted" }`, `sourceMeta = {kind:"uncommitted",key:"uncommitted",label:"Uncommitted local changes.",repoName:"repo",base:null,head:null}`. Start a job with `preparePrompt`, poll `jobOf`/`finished` every 20ms up to 5s, then finish. Assert:

```js
const doc = await finishJob(runtime, job);
assert.equal(doc.format, "walkthrough/v1");
assert.equal(doc.id, key);
assert.deepEqual(doc.generator, { tool: "herdr", version: "0.11.0", backend: "claude", model: "haiku", language: "en", promptVersion: 3 });
assert.equal(doc.cost, 0.002);
assert.equal(doc.diff.files[0].hunks[0].lines[0].text, "one");
assert.equal(doc.walkthrough.parts[0].steps[0].text, "a changed from one to two.");
assert.ok(await readDocument(runtime, key));
assert.deepEqual(await readPointer(runtime, placeKey(repo.top, diff.sk)), { key, top: repo.top, source: diff.sk });
assert.equal(await finishJob(runtime, job), null);
```

Assert `job.meta.task` inside the job folder contains raw task text while the stored document `task` strips text/context; `doc.source` contains no `/synthetic/repo`; `startJob` on the same slot replaces the previous slot job while a different source (`staged`) creates a separate job dir; `keepFailedJob` moves a directory to `<data>/failed/...` and returns a path under `<data>/failed/` (using `~/.walkthrough/failed/<name>` or `WALKTHROUGH_HOME` equivalent without leaking home path? adapter displays path; core return absolute path is fine, test asserts starts with `paths(runtime).failed`). Test `cancelJob` removes the job dir. Test `preparePrompt` differs for `unread`/`generatedPaths` same as existing behavior.

- [ ] **Step 2: Write failing capture tests**

Create `test/capture.test.js` with a real temp git repo and temp runtime. Initialize repo, commit files, modify before start, call `startTurn(runtime, await turnsFolder(runtime, repo), repo, {prompt:"Make two TWO", session:"s1", started: 1000})`, modify files during turn, call `endTurn(runtime, repo, turn)`, then use `listTurns(runtime, folder)` and `turnSource`/`loadSections(runtime.exec, repo, turnSource(turn))` to assert only turn changes appear under scope `turn`. Assert `.git/objects` files and `.git/index` bytes are unchanged by start/end snapshots (same approach as `test/sources.test.js`). Assert `claimRecorder` true for owner `"a"`, false for `"b"` while fresh, true again for `"b"` after setting owner mtime older than a minute, and `closeTurn` writes `interrupted=1` end metadata.

- [ ] **Step 3: Run tests to verify they fail**

Run: `node --test test/generation.test.js test/capture.test.js -v`
Expected: FAIL with missing `change.js`, `generation.js`, `capture.js`.

- [ ] **Step 4: Port engine logic into core modules**

Move `readDiff`/`keyFor`/`preparePrompt`/prompt sizing into `change.js` and `generation.js`; port job slot/run/alive/finished/cancel/finish/failed logic replacing herdr `exec`, `readTextFile`, `writeTextFile` and `dataDir()` with `runtime.*` and state paths. Port turn snapshot/recorder/close logic into `capture.js`. Keep `ENV` shell logic equivalent but honor `runtime.env("HOME")`/`runtime.home()` via the runtime; use `Runtime.readFile/writeFile` for all files. `finishJob` writes the v1 document via `writeDocument` and pointer via `writePointer`, calls `evictDocuments(runtime)`, and validates before writing. Run `npm run sync`.

- [ ] **Step 5: Run tests**

Run: `node --test test/generation.test.js test/capture.test.js test/state.test.js test/core-parity.test.js test/core-contract.test.js -v`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/core/src/change.js packages/core/src/generation.js packages/core/src/capture.js test/generation.test.js test/capture.test.js mods/walkthrough/vendor/core
git commit -m "feat: move change reading, generation jobs and turn capture into core"
```

---

### Task 6: Herdr adapter, shared comments in the view, and hook storage migration

**Files:**
- Create: `mods/walkthrough/runtime.js`
- Modify: `mods/walkthrough/engine.js` (thin wrappers over core; data dir `~/.walkthrough`; v1 docs; shared comments; new comment helpers)
- Modify: `mods/walkthrough/view.js` (shared comment load/add/edit/delete/send cleanup; entry/doc compatibility)
- Modify: `mods/walkthrough/turnview.js` (engine wrapper signatures unchanged; new turn roots)
- Modify: `mods/walkthrough/hooks/turn.sh` (base `WALKTHROUGH_HOME:-$HOME/.walkthrough`, cleanup uses same base)
- Modify: `test/turns.test.js`, `test/sources.test.js` (new turns path + `WALKTHROUGH_HOME` override test)
- Create: `test/herdr-runtime.test.js`
- Run `npm run sync`

**Interfaces:**
- Consumes: all core modules via `./vendor/core/...`; core `readDiff`, `generation`, `capture`, `state`, `comment-store`, `format`.
- Produces `mods/walkthrough/runtime.js`: `buildHerdrRuntime(bindings, {now = Date.now} = {}) -> Runtime`, where `bindings` supplies `{exec, home, appHome, readTextFile, writeTextFile, notify}`. `exec` normalizes rejections to `{code, stdout, stderr}`; `readFile` uses `cat` via exec with `readTextFile` fallback; `writeFile` creates parents and writes a temp file with `writeTextFile` then `mv` atomically; `mkdir` is exclusive; `mkdirp/remove/rename/readdir/stat/touch/copyFile` use shell commands (`cp -p`, `rm -rf`, `mv`, `mkdir`, `touch`, portable `stat`); `env` reads `globalThis.process?.env?.[name]`; `notify` forwards the object to `bindings.notify`.
- Preserves every existing `engine.js` export used by view/turnview: `dataDir`, `ensureDirs`, `copyText`, `postComment`, `programOf`, `backendVersion`, `readDiff`, `agentSessions`, `transcriptMessages`, `matters`, `findShown`, `hasEntry`, `hookScript`, `turnsFolder`, `startTurn`, `endTurn`, `claimRecorder`, `listTurns`, `closeTurn`, `loadRead`, `saveRead`, `readPreferences`, `keyFor`, `preparePrompt`, `promptChars`, `fits`, `jobOf`, `startJob`, `alive`, `finished`, `cancelJob`, `finishJob`, `systemLocale`.
- Adds engine exports for comments: `loadComments(docId)`, `createComment(docId, comment)`, `editComment(docId, id, text)`, `deleteComment(docId, id)`, `deleteComments(docId)`. `findShown(repo, diff, key)` returns `{entry: documentEntry(doc), doc, exact}` or `null` via `findStoredWalkthrough`; `hasEntry(key)` uses `hasStoredEntry`; `startJob` passes `tool:"herdr"` and the update version; `finishJob` returns `documentEntry(doc)` or `null`.

- [ ] **Step 1: Write failing runtime/adapter tests**

Create `test/herdr-runtime.test.js` with Node fs/child_process fake `herdr` bindings in a temp home; call `buildHerdrRuntime(bindings)` and assert:

```js
const runtime = buildHerdrRuntime(bindings);
await runtime.writeFile(`${home}/nested/a.txt`, "one");
assert.equal(await runtime.readFile(`${home}/nested/a.txt`), "one");
await runtime.writeFile(`${home}/nested/a.txt`, "two");
assert.equal(await runtime.readFile(`${home}/nested/a.txt`), "two");
assert.equal(await runtime.mkdir(`${home}/lock`), true);
assert.equal(await runtime.mkdir(`${home}/lock`), false);
const st = await runtime.stat(`${home}/lock`);
assert.equal(st.isDirectory, true);
await runtime.copyFile(`${home}/nested/a.txt`, `${home}/nested/b.txt`);
assert.equal(await runtime.readFile(`${home}/nested/b.txt`), "two");
await runtime.remove(`${home}/nested`);
assert.equal(await runtime.readdir(`${home}/nested`), null);
```

Extend `test/upstream-integration.test.js` to assert `preparePrompt` still matches the existing prompt assertions and that `documentEntry` compatibility fields used by the view (`key`, `model`, `language`, `generatedAt`, `task`, `before`, `walkthrough`) are present.

Update `test/turns.test.js` and `test/sources.test.js`: replace `.herdr/walkthrough/turns` with `.walkthrough/turns`; add a test running `turn.sh start`/`stop` with `WALKTHROUGH_HOME` pointing at a temp directory and assert turns land under `<WALKTHROUGH_HOME>/turns`, not under `.herdr` or `.walkthrough`; keep existing no-repo-write and 20-turn retention assertions.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/herdr-runtime.test.js test/turns.test.js test/sources.test.js -v`
Expected: FAIL on missing `runtime.js` and old turns path expectations.

- [ ] **Step 3: Implement Herdr runtime and rewrite engine as thin adapter**

Implement `mods/walkthrough/runtime.js` and rewrite `mods/walkthrough/engine.js` so module-level `const runtime = buildHerdrRuntime({exec, home, appHome, readTextFile, writeTextFile, notify})`; wrap core functions with the old signatures; keep host-specific `copyText`, `postComment`, `agentSessions`, `transcriptMessages`, `matters`, `hookScript` in the adapter using `runtime` and state paths. `ensureDirs()` calls `initState(runtime)` (migration runs on first use). `readDiff` uses `change.readDiff(runtime, repo, source)`. `startJob` passes `tool:"herdr", version: UPDATE_VERSION`; `finishJob` maps document to `documentEntry`. `loadComments`/comment helpers call `comment-store` with runtime. Update `turnview.js`/`view.js` only where imports/types changed; keep existing prefs code untouched.

- [ ] **Step 4: Wire comments in `view.js` to shared storage**

On reload, load comments for `shown.entry.id` and set `this.comments` (keep `ownComments` filtering by `sk`). Change `saveComment` to async: if an existing comment at `sameSpot` is found call `editComment(docId, existing.id, text)`, else `createComment(docId, {...target, text})`; update `this.comments` with `addComment(this.comments, saved)` so the id is kept, clear input/target. Change remove button to spawn `deleteComment(docId, c.id)` then filter locally; change `send` success to delete each sent comment via `deleteComment` before filtering. Ensure clicks that call async methods use `cx.spawn` where needed. Update comment rendering keys/identity to use comment `id` where available; keep `sameSpot` matching. The task page must not read task text/context from a stored document (v1 stores only task metadata); it may show current `this.task` text only when `entry.task.key === taskKey(this.task)`, otherwise show metadata label/short only. Keep the existing upstream fixture that supplies `entry.task.text` viewable through `documentEntry` compatibility. Comments never enter the document or portable export.

- [ ] **Step 5: Update `hooks/turn.sh` and run tests**

Set `base="${WALKTHROUGH_HOME:-${HOME}/.walkthrough}/turns"` and make the final cleanup use the same base; keep `KEEP=20`, `MAX_BYTES=1048576` and all git snapshot behavior unchanged. Run `npm run sync`, then `npm test`. Expected: all tests PASS, including `herdr-runtime`, `turns`, `sources`, `upstream-integration`, `core-contract`, `core-parity`.

- [ ] **Step 6: Commit**

```bash
git add mods/walkthrough/runtime.js mods/walkthrough/engine.js mods/walkthrough/view.js mods/walkthrough/turnview.js mods/walkthrough/hooks/turn.sh mods/walkthrough/vendor/core test/herdr-runtime.test.js test/upstream-integration.test.js test/turns.test.js test/sources.test.js
git commit -m "refactor: run the Herdr mod on core v1 documents and shared state"
```

---

## Self-Review Notes

- **Spec coverage in this plan:** Phase 0 spikes (Task 1); package layout, pure core, sync/vendor, version parity (Task 2); walkthrough/v1 builder/validator/schema/docs/fixture and offline overlay (Task 3); canonical data dir, migration, legacy adoption, atomic state, config/consent, shared comments, eviction caps (Task 4); change reading, generation/cache/job slots, failure retention, turn capture (Task 5); Herdr adapter, shared comments in UI, hook storage migration (Task 6). Later plans cover CLI/viewer/static export/hooks/Codex backend and the Claude/Codex plugin adapters, which depend on Task 1 findings.
- **Review Focus mapping:** legacy/forward-version -> Task 3/4 tests; concurrent writers -> Task 4/5 tests; stale locks/interrupted writes -> Task 4/5 tests; metadata privacy/prompt materiality -> Task 3/5 tests plus Task 2 parity; offline overlay/line shape -> Task 3 tests.
- **Type consistency:** `Runtime` methods are used with the same names/signatures across state, generation, capture and the Herdr runtime test; document fields match Task 3's `documentEntry`/`buildDocument`/`validateDocument`; job meta carries the diff snapshot in `diff.json` for `finishJob`.
- **Proportion:** task bodies pin signatures, values and tests; implementation bodies remain for the implementer, with ports from existing `engine.js` rather than transcriptions.
