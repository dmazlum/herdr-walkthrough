# Walkthrough document format `walkthrough/v1`

A walkthrough document is one self-contained JSON object, conventionally saved
as `.walkthrough.json`. It carries both the normalized walkthrough and a
snapshot of the diff it explains, so a client can render steps, outdated
states, "Not covered" hunks and task coverage without the repository. The
format is defined by:

- `packages/core/src/format.js` — builder, parser, validator and helpers,
- `schemas/walkthrough.v1.schema.json` — JSON Schema Draft 2020-12,
- `test/fixtures/walkthrough-v1.json` — a checked valid example.

## Top level

| Field | Type | Notes |
| --- | --- | --- |
| `format` | string | Always `"walkthrough/v1"`. |
| `id` | string | Opaque cache key (the existing entry key). No readable absolute paths. |
| `createdAt` | string | ISO date-time of creation. |
| `generator` | object | `{ tool, version, backend, model, language, promptVersion }`. |
| `source` | object | `{ kind, key, label, repoName, base, head }`. |
| `task` | object or null | Task metadata `{ from, label, short, key }`, or `null` when generated without a task. |
| `diff` | object | Embedded diff snapshot: `{ files, unread, generatedPaths, hunkCount, fileCount }`. |
| `walkthrough` | object | Existing normalized walkthrough shape (title, summary, recap, contracts, parts, skipped, asks, dropped, optional omitted). |
| `before` | string[] | Hunk ids from a walkthrough being revised. Old ids not present in the snapshot are allowed. |
| `cost` | number or null | Recorded generation cost. |

Unknown additive **top-level** fields may be added later without changing the
format string. v1 readers ignore them and preserve them untouched when passing
a document through unchanged (for example `parseDocument` keeps the parsed
object intact).

## Embedded diff

`diff.files` lists every file from the captured diff, including generated,
binary and unread entries, in order. Each file is:

```json
{
  "path": "src/a.js",
  "oldPath": null,
  "status": "modified",
  "scope": "working",
  "binary": false,
  "generated": false,
  "hunks": []
}
```

An unread pseudo-file may carry an optional string `unread` reason. Each hunk
stores `id`, `header`, `context`, `oldStart`, `oldLines`, `newStart`,
`newLines`, `added`, `deleted` and `lines`.

Each line is an object `{ "kind", "number"?, "text" }`:

- `kind` is one of `" "` (context), `"+"` (added), `"-"` (removed) or `"meta"`
  (a `\ No newline at end of file` marker).
- `number` is the old-side line number for removed lines and the new-side line
  number otherwise; it is optional and numeric.
- `text` is the line text without its diff prefix (for `meta`, the marker
  itself).

`diff.unread` is `[{ path, why }]`, `diff.generatedPaths` lists generated paths,
and `diff.hunkCount` / `diff.fileCount` record the snapshot's counts.

## Walkthrough and hunk references

`walkthrough` keeps the existing normalized field names so overlay, export and
UI logic can be reused: parts contain steps with `hunkIds`, asks use `hunkIds`,
contract changes use `hunkIds`, and recap architecture components/connections/
groups use `hunkIds`. Weights are `key | normal | skim`, note kinds are
`choice | upkeep | gap | divergence | untested`, and coverage is
`seen | partly | absent`.

Invariants checked by `validateDocument(value, { allowOutdated = false })`:

- All required top-level fields and their required nested fields are present.
- Every referenced hunk id in `walkthrough.parts[].steps[].hunkIds`,
  `walkthrough.asks[].hunkIds`, `walkthrough.contracts[].changes[].hunkIds`
  and `walkthrough.recap.architecture.components[].hunkIds` (as well as
  connections/groups) resolves to a hunk in `diff.files`, unless
  `allowOutdated` is true.
- A hunk id may appear in at most one step (no repeated hunk across steps).
- `before` may contain old ids that are not in the snapshot.
- Every line object has a valid `kind`, an optional numeric `number` and a
  string `text`.

`parseDocument(text)` never throws. It returns `{ ok, errors, doc }`; malformed
JSON, non-objects, validation failures and future versions yield `ok: false`
and `doc: null`. A future major version (`walkthrough/v2`, …) produces an error
containing `"update your client"`. `serializeDocument(doc)` is
`JSON.stringify(doc)`. `buildDocument(...)` produces a fresh document and
`documentEntry(doc)` converts a document to the legacy entry shape.

## Privacy

- **Task privacy:** `task` is metadata only: `{ from, label, short, key }`. It
  never contains full task `text` or previous-prompt `context`. Task matching
  lives only in `walkthrough.asks` and its hunk ids. `buildDocument` strips any
  `text`/`context` (and unknown task fields) and the validator rejects them.
- **Source privacy:** `source` contains only `kind`, `key`, `label`, `repoName`,
  `base` and `head`. It never contains `repo.top`, an absolute repository path
  or a home-directory path. `buildDocument` keeps only those six fields; the
  validator rejects unknown source fields and absolute/home paths in `task`,
  `source` and `generator`.
- **Source label:** `source.label` is free text (a pull request title, a commit
  subject, a turn's description). `/health`, `~/.config` and `/api/v2` are fine
  there. Nothing else reaches it: `portableLabel` replaces the repository's own
  path and any home directory, drive, share or `file:` URL with `…` before the
  document is built, and the validator rejects those forms in a label. A turn's
  label is fixed text; the prompt is shown to the model only.
- Documents can still contain full diff source code, so stored documents and
  exports are private local files; sharing is always explicit.

## Versioning and additive fields

`format` is exactly `"walkthrough/v1"`. Additive optional top-level fields may
be introduced without changing the string; v1 readers ignore unknown fields and
preserve them when passing the document through untouched. Breaking changes
introduce a new major string such as `walkthrough/v2`; writers emit only the
current version, and v1 parsers reject unknown major versions with an
"update your client" error.

## Legacy overlay exception

Legacy 0.11 cache entries lack a diff snapshot. When shown, the adapter overlays
the legacy entry on the current diff for that repository/source and emits a
`walkthrough/v1` document **in memory** using `documentFromLegacy(entry, diff,
sourceMeta, createdAt)`. That builder:

- snapshots the supplied current diff,
- strips legacy task `text`/`context` and computes the task `key`,
- maps `modelOf(entry.model).backend` (unknown models use `modelOf`'s fallback),
- sets `generator.tool` to `"herdr"` and `generator.version` to
  `entry.version ?? 1`.

Such an in-memory document can reference old hunk ids that are no longer in the
current diff. It is therefore readable with
`validateDocument(doc, { allowOutdated: true })` and naturally renders
outdated steps and "Not covered" hunks offline. Strict validation fails until
the walkthrough is regenerated, and non-exact legacy hits stay readable in
memory without overwriting the legacy file. An exact legacy cache hit may be
upgraded atomically to a stored v1 document once strict validation passes.
