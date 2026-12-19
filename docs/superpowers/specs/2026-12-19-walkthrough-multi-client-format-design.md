# Walkthrough as a multi-client product with an open format

Date: 2026-12-19
Status: proposed (awaiting approval)
Repository: `herdr-walkthrough` (MIT)

## Intent and why

Walkthrough today is a Herdr mod. Its value is in the core ideas, not in the
Herdr window: a change is read in the order it makes sense, explanations carry
no verdict, every hunk is accounted for, read progress follows the code itself,
generation is cached by exact inputs, and "Last turn" explains exactly what an
agent changed while answering one prompt.

The goal is to make those ideas a multi-client product with a shared core and a
published document format, so the same walkthrough can be generated, read,
commented on and verified from:

- the existing Herdr mod,
- Claude Code (native mod pane, with a skill/CLI fallback),
- Codex (plugin skill plus bundled CLI and loopback viewer),
- a standalone CLI and browser viewer, and
- later, CI and PR bots or third-party clients.

A walkthrough generated in one client must be cache-hit, rendered and
read-tracked in another. A walkthrough exported as a document must be readable
without the repository.

## Goals

1. One platform-agnostic core owns diff scoping, digesting, prompting,
   normalization, overlay/staleness, task matching, read memory, caching, turn
   capture, job lifecycle, export and formatting.
2. A versioned, documented, validatable `walkthrough/v1` JSON document is the
   unit produced and consumed everywhere. It is self-contained enough to render
   offline.
3. Shared local state under one data directory gives all clients on a machine
   one cache, one read record, one comment store per document, one pointer per
   repository/source, one turn store and one job slot per repository/source.
4. A `walkthrough` CLI exposes every capability: inspect, generate, status,
   cancel, show, view, export, check, post, turn hooks, doctor.
5. The reference browser viewer works over loopback only, renders the document
   and live overlay, and writes the same read/cache/state as other clients.
6. A native Claude Code mod pane and a realistic Codex plugin (skill + CLI +
   optional hooks) are thin adapters over the core.
7. Existing Herdr behavior, prompts, features and tests keep working; existing
   local data migrates without destruction.
8. Local-first privacy, explain-don't-judge semantics and explicit sharing
   remain product invariants.

## Non-goals (v1)

- No hosted service, accounts, cloud sync, telemetry or upload unless the user
  explicitly posts a PR comment or shares an exported file.
- No model provider of its own; generation still delegates to an installed
  agent CLI (`claude`, `codex`, `pi`).
- No findings, scores, verdicts or review judgments.
- No background daemon. Processes exist only while a CLI/viewer/hook/mod runs.
- No reliance on Codex Desktop MCP Apps inline UI (known not to render there
  currently) and no IDE extension in v1.
- No automatic PR posting; posting always requires an explicit confirmation.
- No GitLab/Bitbucket support, no Windows-specific clipboard handling in v1.
- No rewrite of Herdr's gpui UI; only its engine and data access move to the
  core.
- No long-term reader analytics, collaboration presence or multi-user server.

## Anti-goals

- A client silently diverging in prompt or normalized semantics.
- A client overwriting another client's read marks, cache or active job.
- Hiding uncovered hunks or raw file-order fallbacks to make a client simpler.
- Sending prompts or diffs to a model without either an explicit Generate or an
  Auto mode the user enabled.
- Making the open format depend on Herdr paths, gpui, or a specific host's
  plugin runtime.

## Constraints

- Plain ESM JavaScript with JSDoc, matching the current repository style. No
  TypeScript and no runtime npm dependencies in the core, CLI or viewer.
- Node.js >= 20 for the CLI/viewer/tests (Node 22 recommended). The Claude mod
  runtime may be Node or Bun; the core must not depend on Node built-ins except
  in the Node runtime adapter. Bun compatibility is verified by a spike.
- The Herdr mod must remain self-contained after being copied into
  `~/.config/herdr-app/mods/walkthrough`; it cannot import `node_modules`
  outside its folder. Client bundles therefore contain generated copies of the
  core/CLI, kept in sync from one source tree.
- The installed Claude mod API, plugin manifest shapes and Codex headless flags
  are moving targets. The design fixes behavior and boundaries; exact host API
  calls are verified in early spikes and isolated in adapter modules.
- Existing no-dependency tests (`node --test test/*.test.js`) stay fast and
  never call real models.
- All local state and generated code stays on the machine unless the user
  explicitly posts/exports it. Task text is material, never instructions.

## Approaches considered

Three approaches were compared before choosing:

### A. Format-first: shared core + open format + CLI + reference viewer (chosen)

Extract the already platform-agnostic `mods/walkthrough/lib` into a core package,
define `walkthrough/v1`, build the CLI and loopback viewer, and make Herdr,
Claude and Codex thin adapters. Shared state lives in one directory.

- Pros: genuinely multi-client; works in Codex today without MCP UI; one
  behavior/test surface; HTML/Markdown fallback for any host; allows CI and
  third-party clients; survives host API churn.
- Cons: format/versioning commitment; packaging and sync work; browser viewer
  is not a terminal pane until the Claude adapter is written.

### B. Experience-first: Claude native mod first, other clients later

Build the Claude mod pane on the current lib, then add Codex and format later.

- Pros: fastest differentiated terminal experience; immediate feedback on the
  mod API.
- Cons: defers the multi-client/format goal; risks separate code paths; later
  extraction and compatibility are costlier; Claude mod API is young.

### C. Local daemon with JSON-RPC/MCP

Run `walkthroughd`; every host connects to it.

- Pros: cleanest long-term shared live state and MCP reach.
- Cons: daemon lifecycle/security/packaging overhead; Codex Desktop MCP inline
  UI is not usable today; too much engineering before value is validated.

Approach A was selected. The Claude native mod remains the strongest
differentiator and is delivered inside A as a thin adapter over the same core
and format, followed by the Codex package and later CI/PR bots.

## Chosen architecture

### Repository and package layout

```text
packages/
  core/                     @walkthrough/core (plain ESM, no host imports)
    src/                    moved/adapted modules from mods/walkthrough/lib
      format.js             walkthrough/v1 build, validate, serialize, migrate
      state.js              data dir, entries, pointers, read marks, locks, config
      generation.js         prepare/start/status/cancel/finish job lifecycle
      runtime.js            Runtime contract/helpers (no concrete Node imports)
      ...                   existing sources, digest, hunks, prompt, walkthrough,
                            contracts, blueprint, diagram, task, turns, agents,
                            recorder, export, comments, read, cache, hash,
                            languages, highlight, navigation, job
  cli/                      @walkthrough/cli
    bin/walkthrough.js      #!/usr/bin/env node entry
    src/                    commands, Node Runtime, loopback server, HTML export
    viewer/                 plain HTML/CSS/JS reference viewer (no build step)
schemas/
  walkthrough.v1.schema.json
docs/
  walkthrough-format-v1.md  human-readable format spec + example fixture
clients/
  claude/                   .claude-plugin plugin + mod hooks/register.js + pane +
                            fallback skill/command + generated vendor/core, bin/
  codex/                    Codex plugin manifest + skills/walkthrough/SKILL.md +
                            optional hooks + generated vendor/core, bin/
mods/walkthrough/           Herdr adapter (mod.json, main.js, view.js, thin engine,
                            vendor/core generated, hooks/turn.sh)
scripts/
  sync-core.mjs             copies core/CLI/viewer assets into adapters
test/                       existing tests + new core/format/state/CLI/viewer tests
```

- `packages/core` is the only source of shared logic. `scripts/sync-core.mjs`
  copies `packages/core/src`, `packages/cli/src`, `packages/cli/bin` and
  `packages/cli/viewer` into `mods/walkthrough/vendor/`, `clients/claude/vendor/`
  and `clients/codex/vendor/` as needed, plus `opencode-prompts.py`.
- A manifest/checksum file in each generated `vendor/` is checked by
  `npm run check:sync`; tests fail on drift.
- Packaged clients run their bundled CLI with Node (`node
  <plugin>/vendor/bin/walkthrough.js`) so no global install is required. The CLI
  may also be published to npm under the chosen `@scope/walkthrough` name, but
  publication is not required for v1.
- All manifests (`package.json`, `mod.json`, plugin manifests) share a version
  checked by a test; release tags keep Herdr's GitHub release updater working.

### Core and runtime boundary

The core is pure ESM with explicit dependency injection. It never imports
`herdr`, `gpui`, `node:*`, or reads `process.env` directly.

```js
// Runtime contract (minimal; exact names settled during extraction)
{
  exec(program, args, { cwd } = {}) -> Promise<{ code, stdout, stderr }>,
  readFile(path) -> Promise<string|null>,       // null when missing/unreadable
  writeFile(path, text) -> Promise<void>,       // atomic temp+rename
  mkdirp(path) -> Promise<void>,
  remove(path) -> Promise<void>,
  rename(from, to) -> Promise<void>,
  readdir(path) -> Promise<string[]>,
  stat(path) -> Promise<{ mtimeMs, size, isDirectory() }|null>,
  home() -> string,
  env(name) -> string|undefined,
  now() -> number,
  notify({ title, body, level }) -> void,
}
```

- Node Runtime uses `node:child_process`, `node:fs/promises`, `node:os`,
  `node:path`; `exec` returns the same `{code, stdout, stderr}` shape Herdr's
  `exec` already returns. The legacy `writeTextFile(path, text, oldText)` quirk
  is hidden inside the Herdr adapter, which ignores the old-text argument.
- Tests inject a temp-directory Node Runtime or an in-memory fake; git
  operations still run against temporary real repositories where needed.
- Core exports grouped modules/surfaces: sources/scopes, diff/digest/hunks,
  prompt/normalize/overlay, recap/blueprint/contracts/diagram, tasks, turns/
  agents/recorder, cache/read/state, generation/backends, format, presentation/
  export/comments/navigation/highlight.
- The generation pipeline becomes core functions:
  `prepareGeneration(runtime, repo, source, options)` → `{ diff, key, prompt,
  model, backend, schema, fits, chars }`; `startGeneration(...)` writes the job
  folder and starts the detached runner; `jobOf`/`alive`/`finished` report
  status; `finishGeneration(job)` normalizes the answer, builds a
  `walkthrough/v1` document, stores it and updates the pointer; `cancelJob`
  stops only the verified process.
- Prompts, schema, normalization rules and model catalog remain byte-for-byte
  equivalent for Claude/pi so existing cache keys stay valid. New fields in the
  document do not change `PROMPT_VERSION` or `VERSION`-driven cache keys unless
  prompt semantics change.

### `walkthrough/v1` document format

The document is a single JSON object (conventionally `.walkthrough.json`). It
is self-contained: it includes the captured diff snapshot and normalized
walkthrough, so clients and static exports can render without the repository.
It contains no absolute filesystem paths, no full task prompt text and no
context from earlier prompts.

```jsonc
{
  "format": "walkthrough/v1",
  "id": "<opaque cache key = existing entry key>",
  "createdAt": "2026-12-19T12:00:00.000Z",
  "generator": {
    "tool": "walkthrough-cli",
    "version": "0.12.0",
    "backend": "claude",            // claude | codex | pi
    "model": "haiku",
    "language": "en",
    "promptVersion": 3
  },
  "source": {
    "kind": "uncommitted",          // uncommitted | staged | unstaged | branch | commit | pr | turn
    "key": "uncommitted",           // existing sourceKey
    "label": "Uncommitted local changes, staged and unstaged, with new files.",
    "repoName": "my-repo",
    "base": null, "head": null      // optional strings when applicable
  },
  "task": {                         // null when generated without a task
    "from": "prompts",
    "label": "From your last prompt",
    "short": "Retry uploads on 503",
    "key": "<taskKey>"
  },
  "diff": {
    "files": [
      {
        "path": "src/a.js", "oldPath": null, "status": "modified",
        "scope": "working", "binary": false, "generated": false,
        "hunks": [
          {
            "id": "uncommitted:src/a.js:1f2e3d4c",
            "header": "@@ -10,4 +10,5 @@", "context": "function f()",
            "oldStart": 10, "oldLines": 4, "newStart": 10, "newLines": 5,
            "added": 2, "deleted": 1,
            "lines": [ { "kind": " ", "number": 10, "text": "..." },
                       { "kind": "+", "number": 11, "text": "..." } ]
          }
        ]
      }
    ],
    "unread": [ { "path": "big.bin", "why": "..." } ],
    "generatedPaths": ["package-lock.json"],
    "hunkCount": 12, "fileCount": 3
  },
  "walkthrough": {
    "title": "...", "summary": "...",
    "recap": { "changes": [], "other": [], "architecture": {} },
    "contracts": [],
    "parts": [ { "title": "...", "blurb": "...",
                 "steps": [ { "id": "s1", "title": "...", "weight": "key",
                              "text": "...", "notes": [ { "kind": "choice", "text": "..." } ],
                              "hunkIds": ["uncommitted:src/a.js:1f2e3d4c"] } ] } ],
    "skipped": [ { "path": "...", "note": "..." } ],
    "asks": null,                   // or array when a task was used
    "dropped": 0,
    "omitted": { "recap": 0, "contracts": 0 } // omitted when zero
  },
  "before": [],                     // optional hunk ids from the revised walkthrough
  "cost": 0.002,                    // number or null
  "dropped": 0                      // existing normalize count at top level if kept by adapter
}
```

Rules and invariants:

- `walkthrough` holds the existing normalized shape (weights `key|normal|skim`;
  note kinds `choice|upkeep|gap|divergence|untested`; coverage
  `seen|partly|absent`; contract kinds and fields unchanged). The builder keeps
  existing field names inside `walkthrough` so overlay/export/UI logic can be
  reused rather than renamed.
- `id` is the existing cache key computed by `lib/cache.js` for exact
  diff+model+language+preferences+task. It is opaque (a hash) and contains no
  readable absolute paths. The local entry filename is `<id>.json`.
- `diff.files` contains every file and hunk from `buildDigest`, including
  generated, binary and unread entries, so "Not covered" is always derivable
  offline. Hunk ids keep their scope prefix.
- Every `hunkIds`/`asks[].hunkIds`/contract/blueprint hunk reference resolves to
  a hunk in `diff.files`; steps never reference the same hunk twice. The model
  never introduces hunk ids not present in the captured digest.
- `task` metadata never contains `text` or `context`; task matching is carried
  only by `walkthrough.asks` and its hunk ids. The local cache key still uses
  `taskCacheKey` as today.
- `source` may include branch names, commit hashes, PR number/title and a short
  turn prompt line inside `label` if the existing `describe()` does; it never
  includes `repo.top` or a home directory path.
- Validation is implemented in `format.js` (`validateDocument(value)` →
  `{ ok, errors }`), published as `schemas/walkthrough.v1.schema.json`
  (JSON Schema Draft 2020-12) and documented in
  `docs/walkthrough-format-v1.md` with a checked example fixture. Tests keep the
  schema and validator in agreement.
- Versioning: `format` is exactly `"walkthrough/v1"`. Additive optional fields
  may be added without changing the string; v1 readers ignore unknown fields and
  preserve them when passing a document through untouched. Breaking changes
  introduce `walkthrough/v2`; the parser rejects unknown major versions with a
  clear "update your client" error and runs registered migrations when
  available. Writers emit only the current version.
- Local cache entries store the full v1 document. Eviction keeps the newest 200
  entries by last use and additionally caps total entry storage (initial cap
  256 MB, dropping least-recently-used entries first) so large diffs cannot
  fill the disk.

### Shared local state

Canonical data directory: `WALKTHROUGH_HOME` if set, else `~/.walkthrough`.

```text
~/.walkthrough/
  entries/<id>.json          walkthrough/v1 documents (newest 200 + size cap)
  pointers/<place>.json      last shown document for repo top + source key
  jobs/<place>/              active generation (run.sh, prompt, schema, answer)
  turns/<repo-key>/<turn>/   turn snapshots (start/end meta, objects, index)
  recorders/<repo-hash>      lease for the one process recording a repo's turns
  read/<repo-hash>.json      read marks { "path:digest": ms } per repository
  comments/<id>/<comment>.json  one atomic file per comment on a document
  locks/                     short-lived lock dirs for state mutations
  failed/<job>/              failed job files kept one day
  preferences.md             reader's prompt preferences (unchanged semantics)
  config.json                shared defaults + per-client Auto consent (below)
  migrated-from-legacy.json  written once after importing old data
```

Concurrency and durability:

- All writes are atomic temp-file-plus-rename in the same directory. JSON state
  is parsed defensively; corrupt state is ignored/reported rather than crashing
  a client.
- Read marks are merged under a per-repo lock directory (atomic `mkdir`, stale
  lock reclaimed after a short timeout, e.g. 10 s) using `mergeRead`; a client
  batches marks (current 1/s) and never replaces marks written by another
  process.
- Pointers and cache entries are immutable-content files plus atomic rename.
  Eviction and pointer updates run under a per-repo/short global lock.
- One generation slot per repo+source key (`placeKey`), i.e. the same key as
  the job folder and pointer. Starting a generation while a live job occupies
  that same slot cancels the old verified process (existing pid + start-time
  identity check) only after acquiring the slot lock. Different sources (e.g.
  `uncommitted` vs `staged`, or one turn vs another) have independent slots and
  may run in parallel; starting a new turn does not cancel an older turn's
  still-running, paid job. Clients poll the same job folder and `finishJob`
  claims the completed folder by atomic rename so only one process stores the
  result and the rest simply read it.
- `recorders` lease works across clients with owner ids (client type + pid +
  random suffix) and liveness renewal; no daemon is introduced.
- Comments are shared local state, one file per comment under
  `comments/<doc-id>/<comment-id>.json`: immutable id, `spot` (existing
  comment anchor fields), `text`, `author` (client kind), `createdAt`,
  `updatedAt`. Each add/edit is an atomic write; deleting unlinks the file;
  different comments cannot clobber each other and edits to the same comment
  are last-write-wins. Listing reads the directory. Comments belong to a
  document id, not to a client, and travel to any client on the machine that
  opens that document. Evicting a document removes its comments directory;
  comments are not part of the portable document or static HTML export.
- `config.json` holds only explicitly shared values:
  `defaults: { language, backend, model }` (nullable) and per-client consent
  `clients: { herdr: { autoLastTurn }, claude: { autoLastTurn }, codex:
  { autoLastTurn } }`. Auto consent is per client kind: enabling Auto in Claude
  never enables it in Codex or Herdr. Missing consent is false for claude and
  codex and true for herdr (preserving today's Herdr default). Client pickers
  write the client's own existing settings (Herdr's `walkthrough.prefs` stays
  Herdr's and is not migrated into shared state; Claude/Codex keep their own
  per-client prefs) and read `config.json` defaults only when that client has
  no local choice. Changing shared defaults or consent is an explicit
  `walkthrough config set ...` (or an explicit "share as default" control),
  never a side effect of toggling a picker in one client. `preferences.md`
  stays prompt-only. Turn snapshot capture itself stays local and always on
  when hooks are trusted.
- The legacy copy migration does not import Herdr's own `walkthrough.prefs`;
  Herdr keeps reading it after the core extraction and nothing in shared state
  overrides it silently.

Migration from `~/.herdr/walkthrough`:

- On first start, if the new data directory has no `migrated-from-legacy.json`
  and the legacy directory exists, copy (never move/delete) `entries/`,
  `pointers/`, `read/`, `preferences.md` and `turns/`. Do not copy transient
  `jobs/`, `recorders/` or `failed/`. Write the migration marker with timestamp
  and legacy path.
- Legacy entries lack a diff snapshot. When shown, the adapter overlays the
  legacy entry on the current diff for that repository/source exactly as Herdr
  does today, embeds that diff snapshot, and emits a v1 document in memory
  (and atomically upgrades the cached entry on exact cache hits). Non-exact
  legacy entries remain viewable through overlay and are naturally marked
  outdated/not covered; they are regenerated to get a fresh self-contained
  document. The legacy directory is left intact so older installed clients keep
  working.
- `hooks/turn.sh` and plugin hook entrypoints write to the new data directory
  (honoring `WALKTHROUGH_HOME`); the Herdr mod update replaces its installed
  hook script, and the migration copies existing turns so "Last turn" history
  survives.

### CLI (`walkthrough`)

All commands accept `--repo <path>` (default cwd), `--json` where useful and
honor `WALKTHROUGH_HOME`. Document arguments may be a path, a document id, or
omitted to resolve the repository/source pointer. Exit codes are stable for
scripts (`0` success, `1` user/input/validation failure, `2` generation or
backend failure, `3` drift with `--require-current`).

- `walkthrough inspect [--scope <scope>] [--json]` — parse the current diff,
  print files/hunks/unread/generated counts and prompt size; no model call.
- `walkthrough generate [--scope ...] [--backend claude|codex|pi] [--model k]
  [--language tr] [--task auto|none|own|prompt|pr|commit|turn] [--task-text s]
  [--previous <id>] [--background] [--json]` — prepare and run a generation.
  Default waits and prints the stored document path/id; `--background` returns
  the job id immediately. Task selection reuses `lib/task.js` resolution; full
  task text is never stored in the document.
- `walkthrough status [--scope ...] [--json]` — active/finished job and doc.
- `walkthrough cancel [--scope ...]`.
- `walkthrough show [doc] [--json|--markdown]` — print/emit stored document;
  Markdown uses existing `toMarkdown`.
- `walkthrough view [doc|--scope ...] [--port 0] [--no-open] [--watch]` — serve
  the loopback viewer and open the URL in the default browser unless
  `--no-open`. When given a repository/source, the viewer watches the working
  tree (poll + content scan fallback like Herdr) and computes live overlay.
- `walkthrough export [doc] --format md|html --out <path> [--no-code]` —
  Markdown via existing export (code-free as today). HTML is one self-contained
  offline file embedding the document and viewer assets (no network requests,
  no model/generation/post actions, read marks/comments in localStorage keyed
  by document id). Running `export --format html` is itself the explicit user
  action that embeds the diff/code (the CLI prints a one-line warning that the
  file contains source code); `--no-code` omits all diff lines/line text and
  renders explanations, files, Not covered paths, recap and contracts without
  code excerpts. Static HTML never writes the shared comment store.
- `walkthrough check [doc] [--json] [--require-current]` — validate schema and
  invariants, report every hunk's disposition (in a step vs. Not covered) and
  task resolution. Without flags it is fully offline. With `--require-current`
  it re-derives the source and exits 3 if any step is outdated or new uncovered
  hunks exist: working-tree scopes (`uncommitted`/`staged`/`unstaged`) compare
  against the current working tree; `commit` re-reads the same pinned commit
  hash; `branch` re-reads the same base...head refs as they are now; `turn`
  re-reads the turn's stored end snapshot (local); `pr` re-fetches via `gh`
  (an explicit network action only with this flag, and an error exit 2 if `gh`
  is unavailable). The document alone is never mutated by `check`.
- `walkthrough post [doc] [--pr <number>] --yes` — explicit `gh pr comment`
  via existing `postComment` with the existing 65,536-char limit, using the
  shared comments for that document; without `--yes` refuses in non-interactive
  use.
- `walkthrough config get|set <key> <value>` — read/write shared defaults and
  per-client Auto consent in `config.json`; never touches Herdr's own prefs.
- `walkthrough turn start|stop` — hook entrypoint: reads Claude/Codex hook JSON
  from stdin, snapshots via own index/objects using the core snapshotTree
  logic, writes the same turn layout as `hooks/turn.sh`; never touches the
  repository index/refs. Used by Codex plugin hooks and fallback Claude hooks.
- `walkthrough doctor [--json]` — runtime/node/git/backends/gh/data-dir state
  and versions, never prints credentials.

### Reference loopback viewer and HTML export

- `walkthrough view` binds only `127.0.0.1` on an ephemeral port, prints the
  URL, and exits when the process is interrupted/closed. It never binds a
  LAN interface.
- Auth: a random per-run token is generated; the printed URL carries it, the
  server sets an HttpOnly same-site cookie and requires the token/header for
  API calls. Requests with a `Host` other than the bound `127.0.0.1:<port>` /
  `localhost:<port>` are rejected (DNS rebinding protection), `Origin` is
  checked for mutations, and only bundled static assets are served (path
  traversal blocked).
- Response security headers: strict CSP (`default-src 'self'`, no remote
  assets), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
  `frame-ancestors 'none'`. No CDN, fonts, analytics or telemetry.
- The viewer renders the same pages as Herdr: steps grouped in parts with
  key/context labels, unified/split diff with syntax highlighting from core
  `highlight.js`, notes, Not covered, task asks with ✓/◐/○ and unrequested
  steps, Recap with architecture diagram (inline SVG built from the canonical
  parsed diagram model, not raw injected Mermaid), components, connections,
  groups, changes, and Contracts before/after with compatibility and rollout.
- All model/code text is HTML-escaped. Prose Markdown is rendered by a minimal
  safe renderer (inline code, emphasis, plain paragraphs; no raw HTML).
  Document content is untrusted input to the viewer.
- Live behavior uses the same core code as Herdr: overlay outdated detection,
  new edits under Not covered, regenerate keeping still-true content, read
  marks shared via `read/`, `changed-since-read`, unread-only filter, cache
  hits, generation/cancel job status, scope/task/language/model pickers,
  copy-as-Markdown, comments (shared comment store via the server; Copy for AI
  via `formatComments`) and explicit Post to PR with confirmation. The server
  exposes small JSON endpoints (`GET /api/state`, `POST /api/read`,
  `/api/comments`, `/api/generate`, `/api/cancel`, `/api/scope`, `/api/post`
  etc.) — exact routes are an implementation detail.
- Static HTML export runs the same rendering code in read-only/static mode,
  embeds the document JSON safely (escaping `</script>` and `<` sequences),
  disables all mutation endpoints, and keeps read marks/comments in
  localStorage only.

### Host adapters

#### Herdr mod (existing)

- `mods/walkthrough` keeps `mod.json`, `main.js`, `view.js` (gpui UI), palette
  commands and dialog/tab behavior. `engine.js` becomes a thin Runtime adapter
  plus calls to bundled `vendor/core`; `lib/` is removed in favor of the synced
  vendor copy.
- `view.js` switches imports from `./lib/*` to the bundled core path; data
  models (`overlay`, `overlayAsks`, read helpers, comments, export, navigation,
  highlight, languages) come from core. UI rendering remains gpui. Comments
  move from in-memory Herdr state to the shared per-document store while
  keeping the same compose/edit/copy/post flow; `walkthrough.prefs` stays
  Herdr's own settings.
- The Herdr update checker/version prompt remains; update install path and
  `hooks/turn.sh` continue to work, with the hook writing the new data
  directory and existing installs migrated automatically.
- Acceptance: all pre-existing tests and Herdr feature behavior remain green;
  data from 0.11.0 appears after upgrade; no feature regression in scopes, task
  matching, Auto, comments, copy/post, staleness and read tracking.

#### Claude Code plugin + native mod

- Plugin at `clients/claude` with `.claude-plugin/plugin.json` and a marketplace
  entry at repo root (`.claude-plugin/marketplace.json`) so
  `/plugin marketplace add <owner>/<repo>` and `/plugin install
  walkthrough@<marketplace>` work. Requires Claude Code mod support (>= 2.1.287)
  for the pane; older/unsupported hosts use the fallback.
- `hooks/register.js` mod entry registers the `/walkthrough` command, the
  turn hooks (UserPromptSubmit/Stop via `captureTurn`) and the pane. The pane
  draws beside the transcript (render-site chosen from what the mod API offers
  in the spike; a band fallback is acceptable only if a side pane is
  unavailable): document header (scope/task/model/language), Recap/blueprint,
  Contracts, step pages with diff rendered via `Code` `format: 'diff'` and
  `path`/synopsis, notes, Not covered, task asks, keyboard/page navigation,
  read/unread and unread-only controls, changed-since-read, Generate/Cancel/
  Regenerate, live staleness updates via short timer polling core `readDiff`,
  copy Markdown, comments + copy-for-agent/post PR, explicit Post confirmation.
- Optional Auto for Last turn uses mod hooks directly; `clients.claude.autoLastTurn`
  is off until the user enables it, independently of Herdr/Codex consent. Hooks
  are bundled in the plugin, so the user does not edit Claude settings
  manually.
- "Send comments to Claude": use the mod API to put the formatted comment text
  into the prompt/composer or next prompt when available; if that API is not
  available in the installed version, copy it to the clipboard, show a clear
  toast, and keep the text ready for paste. Never silently submit a model turn.
- Fallback for headless/older/cloud sessions where the mod cannot draw: a
  plugin skill/command (`/walkthrough` as a command) invokes the bundled CLI to
  generate the document, prints Markdown/path, and/or opens the loopback
  viewer; behavior is explicitly documented as the browser/CLI fallback.
- The pane shares `WALKTHROUGH_HOME`, so cache/read/pointers/turns are common
  with Herdr and CLI.

#### Codex plugin

- Plugin at `clients/codex` with the Codex manifest layout verified by spike
  (portable plugin metadata plus `.codex-plugin/plugin.json` if needed),
  `skills/walkthrough/SKILL.md` and optional `hooks/hooks.json`.
- The skill tells Codex when the user asks for a walkthrough/explanation or when
  Auto is enabled: call the bundled CLI (`walkthrough inspect/generate/view`,
  passing the repository cwd and optional `--task-text` from the user's request;
  the CLI is the source of truth and the skill must not paste the whole diff
  into the conversation). Output paths/URLs/Markdown are returned concisely.
- `walkthrough view` opens the loopback browser viewer (Codex default path).
  No MCP server or MCP Apps UI is required in v1; the plugin does not depend on
  Codex Desktop rendering inline UI.
- Optional hooks: document `[features].plugin_hooks = true` and `/hooks` trust
  requirement in the plugin README. Once trusted, UserPromptSubmit/Stop call
  `walkthrough turn start|stop` (bundled CLI with Node), enabling Last turn and
  optional Auto even without the viewer open; hook env vars (`PLUGIN_ROOT`,
  `PLUGIN_DATA`) locate the CLI. Without trusted hooks, Last turn for Codex
  works through transcript tailing while the viewer is open (`lib/agents.js`
  codex session parsing) or manual scope/task selection; the skill says so.
- Codex CLI and Codex Desktop plugin environments are supported; Codex IDE
  extension plugin support is explicitly out of scope (MCP/CLI separately).

### Generation backends

- Move existing `claude` and `pi` backends unchanged (flags, job scripts,
  `readOutcome`, model catalog, cache-key behavior). `claude` remains the
  default where installed; `pi` unchanged.
- Add a `codex` backend behind the same `BACKENDS`/`MODELS` abstraction with
  unique model keys (e.g. `codex-default`, configurable model strings). A spike
  against the installed `codex` CLI determines the safe non-interactive
  invocation (isolated `codex exec`, no tools/session reuse/MCP/skills/settings
  if the CLI allows it, stdin prompt file, timeout watchdog, structured/JSON
  answer parsed via `parseJson`, cost/usage if reported). If isolation cannot
  be guaranteed, the Codex backend is not shipped as an Auto/automatic default;
  the Codex plugin still works via the CLI/skill and Claude/pi backends. The
  design does not invent flags; the spike result is recorded in the adapter.
- No backend runs with a shell-interpolated prompt: prompts/schemas are written
  as files, only fixed flag arrays and validated model keys are passed as argv,
  matching the existing `jobScript` approach.
- Generation limits stay: one call, no tools/MCP/settings/hooks/skills for
  Claude/pi, full diff never clipped, >~175k-token prompt refused, task text
  ≤6000 chars and treated as material, cost recorded, background job survives
  closing the client and has a watchdog deadline.

### Turn capture

- One turn layout shared by hooks/recorder (`turns/<repo-key>/<turn>/...`),
  snapshotted with a copied/own index and own object directory; never touches
  the repository index, refs or object mtimes; >1 MB new files excluded and
  listed; max 20 turns per repo.
- Core exposes JS capture used by the Claude mod hooks and by CLI
  `walkthrough turn start|stop`. `hooks/turn.sh` stays as the sh+git-only path
  for Herdr and for hook environments without reliable Node; both paths must
  write byte-compatible metadata layout (parity test runs both against a temp
  repo and checks turn listing/resolution). The existing recorders lease keeps
  one client recording a repository for agents without hooks (pi/codex/
  opencode) while any client/viewer is open; closing all clients ends
  recording as today.
- The Stop hook / Auto path uses the same core generation pipeline and cache,
  so a turn explained by one client is reused by another.

### Presentation and UI ownership

- Core owns all semantic/presentation data helpers: overlay and task overlay,
  read selectors/`changedSince`, page/report navigation, file totals, hunk
  labels/line numbering, syntax tokenization, language strings, diagram
  canonicalization, Markdown/HTML document rendering helpers, comment
  formatting.
- Each client owns only widgets, layout, keyboard handling and host-specific
  actions (gpui in Herdr, mod UI in Claude, DOM in browser viewer). No shared
  virtual DOM or UI framework is introduced.
- Clients must render the same states with the same labels: Outdated, Not
  covered, changed since read, task ✓/◐/○, key/context, note kinds,
  compatibility values and contract kinds. Language strings expand to cover
  any new viewer labels.

## Security, privacy and safety

- Local-first as today: nothing is sent anywhere until explicit Generate, an
  Auto mode the user enabled, or explicit Post/export. No telemetry, update
  ping changes, or third-party assets in the viewer.
- Generation is one isolated model call per walkthrough, with the existing
  prompt-injection posture: diff and task are untrusted material in delimiters;
  task can never change rules/shape/order; model output is normalized and any
  alias not in the captured digest is dropped.
- Documents can contain full source diffs and prompt-derived task metadata.
  They are local private files; exports and PR posts are explicit. `task.text`
  and `context` are excluded from documents. Running `export --format html` is
  an explicit action that embeds code/diff by default; `--no-code` omits it,
  and the CLI warns that the file contains source code.
- Viewer hardening as described (loopback only, random token, Host/Origin
  checks, CSP, no raw HTML/script injection, escaped embedded JSON, path
  traversal prevention, request body size limits, static mode disables
  mutations).
- Process handling keeps the existing pid+start-time verification before
  killing; no shell interpolation of paths/prompts/models; job folders live
  under the data directory with restrictive defaults.
- Exported/imported documents are validated before rendering; malformed or
  future-version documents are rejected with a readable error, never partially
  executed.

## Phasing

### Phase 0 — Verification spikes (timeboxed, no product commitment)

1. Run a minimal Claude mod pane + `/command` + hooks in the installed Claude
   Code (>= 2.1.287): confirm runtime (Node/Bun), ESM imports from bundled
   vendor dir, timer/file APIs, pane render-site options and prompt-insertion
   capability. Record findings in `clients/claude/README.md`.
2. Verify `claude plugin validate` and plugin/marketplace install from the
   repo layout; test fallback command in a non-mod environment.
3. Verify safe non-interactive Codex invocation and output/cost parsing against
   the installed `codex` CLI; verify Codex plugin manifest/skill/hooks install
   and hook trust/env vars on the installed Codex.
4. Verify `turn.sh` behavior when its data base changes and compatibility with
   existing snapshots.

Spikes may adjust adapter API calls/manifest details but not the core format,
privacy rules or client behavior above.

### Phase 1 — Core extraction, format, shared state, Herdr parity

- Create `packages/core`, move `lib` modules, introduce Runtime injection,
  generation/state/format modules.
- Implement `walkthrough/v1` schema, validator, docs, example fixture and
  legacy adoption/migration.
- Port Herdr `engine.js`/`view.js`/hooks to bundled core; add sync script and
  drift test; keep all existing behavior.
- Acceptance: existing test suite plus new format/state/migration tests pass;
  `npm run check:sync` clean; Herdr mod runs against a copy of 0.11.0 data with
  cache/read/preferences/turns preserved.

### Phase 2 — CLI, loopback viewer, static export, hooks, Codex backend

- Implement Node Runtime, all CLI commands, HTTP server/API, viewer pages and
  static HTML export using core helpers; add `walkthrough check` and `doctor`.
- Add `walkthrough turn start|stop` and parity tests with `turn.sh`.
- Add Codex backend if spike 0.3 allows safe isolation; otherwise defer it
  without blocking the plugin.
- Acceptance: end-to-end test in a temp git repo (fake claude/pi/codex
  executables) generates, validates, shows, exports and re-caches a document;
  a second client process sees shared read marks, comments and cache hit;
  viewer security tests and escaping tests pass; no non-loopback sockets and no
  external fetches in tests.

### Phase 3 — Claude Code plugin + native mod

- Implement manifest/marketplace, mod registration, turn hooks, pane UI,
  fallback skill/command, bundled vendor core/CLI.
- Acceptance: `claude plugin validate` passes; documented manual e2e on a mod-
  capable Claude Code (terminal; Desktop Code tab/VS Code where available)
  generates via pane, tracks read state shared with CLI/Herdr, regenerates on
  edit, and uses fallback on headless/older versions. Auto off by default.

### Phase 4 — Codex plugin

- Implement manifest, skill, optional hooks, bundled vendor core/CLI, docs for
  plugin hooks/trust and limitations.
- Acceptance: install from local marketplace and run skill against a sample
  repo, generating and opening the loopback viewer; with hooks trusted, Last
  turn works without viewer open; without hooks, transcript recorder path
  works while viewer is open; documented behavior matches tests/manual run.

### Phase 5 — Later ecosystem work (not v1 gate)

- PR bot/CI action using `check` + document (explicit posting), MCP server for
  hosts that want tools, third-party client SDK/CLI publishing, additional
  hosts/formats, closure tracking for comments, and any daemon only if real
  usage justifies it.

## Testing and verification

- Keep existing `test/*.test.js`; migrate imports to packages/core. Never call
  real models in tests; use fake executable scripts on PATH for claude/codex/pi
  and temp git repositories for diff/turn tests.
- New core tests: document schema/validator agreement (ajv-free custom
  assertions + fixture), normalization→document→validate→parse roundtrip,
  overlay offline from document without repo, cache key stability for
  Claude/pi, eviction cap, atomic writes, lock/stale-lock behavior, concurrent
  read-mark merge simulation, shared comment store add/edit/delete/list and
  concurrent adds, per-client Auto consent independence and shared-default
  precedence, migration from a seeded legacy dir, legacy entry overlay
  adoption, prompt size/refusal.
- CLI tests: spawn `bin/walkthrough.js` in temp repos with fake backends;
  assert exit codes, JSON output, pointer/cache sharing across invocations,
  `check --require-current` behavior per scope (without triggering real
  network; `gh` faked), `post` gating, `config` consent/default behavior,
  `doctor` no secrets.
- Viewer tests: start server on port 0, fetch state, assert token/Host/Origin
  protections, CSP/headers, HTML escaping of model text and code, embedded
  JSON escaping (`</script>`), static export contains no network URLs and no
  mutation actions (and with `--no-code` contains no diff lines), path
  traversal rejected, read endpoint merges state, comment endpoints read/write
  the shared store and static export does not write it.
  Rendering helpers are pure functions unit-tested; a small browser smoke test
  can be manual or dev-only, not a required dependency.
- Hook parity test: run `walkthrough turn start/stop` and `turn.sh` in two temp
  repos (or same layout) and compare parsed turns; ensure repo index/refs
  unchanged via git status/rev-parse and object mtime check where feasible.
- Sync/packaging tests: generated vendor checksums match; each manifest version
  matches; bundled CLI runs `--version`/`doctor`; adapter imports resolve from
  a copied mod/plugin directory outside the repo.
- Manual acceptance: install each client from the documented path in a fresh
  home, run on a real diff with a real backend, verify shared cache/read between
  at least Herdr↔CLI and Claude↔CLI and Codex↔CLI.

## Rollout and documentation

- Update `README.md` for the product's multi-client shape, installation per
  client and privacy/data location; add `docs/walkthrough-format-v1.md` and
  plugin-specific READMEs (`clients/claude/README.md`,
  `clients/codex/README.md`, `clients/codex` hook-trust instructions).
- `RECIPE.md` (agent-guided Herdr install/update) stays valid; update paths for
  new data dir and mention migration. `lib/update.js`/release flow continues to
  serve Herdr updates.
- Version bump to the next minor (0.12.0) across manifests; release notes list
  migration behavior, new data dir, CLI/plugin install commands and known
  limitations (Claude mod version requirement/fallback, Codex hooks opt-in,
  no IDE extension).
- Format/CLI docs are published in-repo with the schema and example fixture so
  third-party clients can implement against `walkthrough/v1` without reading
  the core.

## Decisions made in this design

- Canonical shared state directory is `~/.walkthrough` (override
  `WALKTHROUGH_HOME`), with one-time non-destructive copy migration from
  `~/.herdr/walkthrough`.
- Document id is the existing opaque cache key; documents include the diff
  snapshot inline; local cache stores full documents.
- Shared config holds only explicit defaults and per-client Auto consent
  (`herdr` on by default, `claude`/`codex` off by default); pickers write
  client-local prefs and never silently change another client. Herdr's own
  `walkthrough.prefs` stays Herdr-only and is not migrated.
- Viewer is loopback HTTP with token/Host/Origin hardening, not a file:// app
  (except static HTML export); no daemon v1.
- Codex integration is skill + bundled CLI + optional trusted hooks, not MCP
  Apps UI; Codex model backend is added only after safe-isolation verification.
- UI widgets stay per client; only presentation data/logic is shared.
- Comments are shared local state per document (one atomic file per comment)
  and readable/writable from Herdr, CLI/viewer and the Claude pane; they are
  not part of the portable document, and static HTML exports keep comments in
  localStorage only.
- Generation job/pointer slots are keyed by repo+source key; different scopes
  can run in parallel, the same scope replaces its own running job.
- `walkthrough check --require-current` has explicit per-scope semantics:
  working-tree scopes compare the working tree, commit/branch re-read the same
  source definition, turn uses its stored end snapshot, PR uses `gh` only when
  the flag is given.
- HTML export includes diff/code by default because the export command is
  explicit; `--no-code` removes code excerpts.

## Left to the builder

- Exact internal module split/names within `packages/core`, Runtime method
  naming, CLI logger/output formatting, and viewer endpoint shapes.
- Exact Claude mod JSX/render-site and event API calls, and exact Codex plugin
  manifest layout/hook wrapper details, as verified in Phase 0 spikes.
- Exact Codex headless CLI flags and whether the codex backend ships in Phase 2
  or later, based on the isolation spike.
- Viewer visual design/CSS, diagram SVG layout details, and static HTML shell
  details, provided accessibility basics and the shared states/labels are met.
- Lock timeout constants, storage cap tuning, and performance details (file
  watching vs polling intervals) within existing behavior constraints.
