// Shared local state: the canonical data directory, one-time legacy copy
// migration, atomic document/pointer/read/config stores, locks, and legacy
// entry adoption. Everything here goes through the injected Runtime.

import {
  documentEntry,
  documentFromLegacy,
  parseDocument,
  serializeDocument,
  validateDocument,
} from "./format.js";
import { mergeRead } from "./read.js";
import { longHash } from "./hash.js";
import { placeKey } from "./cache.js";
import { validStateId, copyTree, legacyDir, paths, readJson, writeJson } from "./runtime.js";
import { deleteComments } from "./comment-store.js";

export const MAX_ENTRIES = 200;
export const MAX_ENTRY_BYTES = 256 * 1024 * 1024;
export const LOCK_STALE_MS = 10_000;
export const LOCK_WAIT_MS = 5_000;

const CONFIG_KEYS = new Set([
  "defaults.language",
  "defaults.backend",
  "defaults.model",
  "clients.herdr.autoLastTurn",
  "clients.claude.autoLastTurn",
  "clients.codex.autoLastTurn",
]);
const BOOLEAN_CONFIG_KEYS = new Set([
  "clients.herdr.autoLastTurn",
  "clients.claude.autoLastTurn",
  "clients.codex.autoLastTurn",
]);

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// Share startup across the view and jobs, but allow retries after a failed migration.
const startup = new WeakMap();

export async function ensureState(runtime) {
  const dir = paths(runtime).data;
  let task = startup.get(runtime);
  if (!task || task.dir !== dir) {
    task = { dir, ready: initState(runtime) };
    startup.set(runtime, task);
  }
  try {
    await task.ready;
  } catch (error) {
    if (startup.get(runtime) === task) startup.delete(runtime);
    throw error;
  }
}

/**
 * Create the canonical state directories and, on first use, copy durable legacy
 * data from ~/.herdr/walkthrough. The legacy directory is never modified.
 * @returns {Promise<{ dir: string, migrated: boolean }>}
 */
export async function initState(runtime) {
  const p = paths(runtime);
  for (const dir of [
    p.data, p.entries, p.pointers, p.jobs, p.turns, p.recorders,
    p.read, p.comments, p.locks, p.failed,
  ]) {
    await runtime.mkdirp(dir);
  }

  if (await runtime.stat(p.marker)) return { dir: p.data, migrated: false };

  const legacy = legacyDir(runtime);
  const legacyStat = await runtime.stat(legacy);
  if (!legacyStat || !legacyStat.isDirectory) return { dir: p.data, migrated: false };

  return await withLock(runtime, "migration", async () => {
    if (await runtime.stat(p.marker)) return { dir: p.data, migrated: false };
    // Stage inside the lock. Reclaiming an abandoned migration removes its partial copy.
    const staging = `${p.locks}/migration`;
    for (const name of ["entries", "pointers", "read", "turns", "preferences.md"]) {
      await copyTree(runtime, `${legacy}/${name}`, `${p.data}/${name}`, { staging });
    }
    await writeJson(runtime, p.marker, { from: legacy, at: runtime.now() });
    return { dir: p.data, migrated: true };
  }, { staleMs: 120_000, waitMs: 125_000 });
}

/**
 * Run `fn` while holding an exclusive lock directory. A lock whose directory
 * mtime is older than `staleMs` is reclaimed; a live lock times out after
 * `waitMs` with a clear error.
 */
export async function withLock(runtime, name, fn, { waitMs = LOCK_WAIT_MS, staleMs = LOCK_STALE_MS } = {}) {
  const locks = paths(runtime).locks;
  const lockDir = `${locks}/${name}`;
  await runtime.mkdirp(locks);
  const started = runtime.now();
  let waited = 0;
  let acquired = false;
  try {
    while (!acquired) {
      if (await runtime.mkdir(lockDir)) {
        acquired = true;
        break;
      }
      const observed = await runtime.stat(lockDir);
      if (observed && runtime.now() - observed.mtimeMs > staleMs) {
        // Claim this exact observed stale lock exclusively before removing it:
        // two waiters must not both remove, with the second deleting the fresh
        // lock the first just acquired.
        const claimDir = `${lockDir}.reclaim-${longHash(String(observed.mtimeMs))}`;
        const claimed = await claimStale(runtime, claimDir, staleMs);
        if (claimed) {
          let removed = false;
          try {
            const current = await runtime.stat(lockDir);
            if (
              current
              && current.mtimeMs === observed.mtimeMs
              && runtime.now() - current.mtimeMs > staleMs
            ) {
              await runtime.remove(lockDir);
              removed = true;
            }
          } finally {
            try {
              await runtime.remove(claimDir);
            } catch {
              // Best effort cleanup of the claim directory.
            }
          }
          if (removed) continue;
        }
      }
      if (Math.max(waited, runtime.now() - started) >= waitMs) throw new Error(`lock busy: ${name}`);
      await runtime.sleep(25);
      waited += 25;
    }
    return await fn();
  } finally {
    if (acquired) {
      try {
        await runtime.remove(lockDir);
      } catch {
        // Releasing a lock is best effort.
      }
    }
  }
}

/**
 * Take the reclaim claim for a stale lock. A claim left by a process killed
 * mid-reclaim is itself stale after the same rule, so it is removed and taken
 * again; a fresh claim keeps the other waiter out.
 */
async function claimStale(runtime, claimDir, staleMs) {
  if (await runtime.mkdir(claimDir)) return true;
  const held = await runtime.stat(claimDir);
  if (!held || runtime.now() - held.mtimeMs <= staleMs) return false;
  // Serialize recovery of this claim generation too. A delayed waiter must
  // recheck the timestamp before removing what may now be a new claim.
  const guard = `${claimDir}.reclaim-${longHash(String(held.mtimeMs))}`;
  if (!(await claimStale(runtime, guard, staleMs))) return false;
  try {
    const current = await runtime.stat(claimDir);
    if (current?.mtimeMs !== held.mtimeMs) return false;
    await runtime.remove(claimDir);
    return await runtime.mkdir(claimDir);
  } finally {
    await runtime.remove(guard).catch(() => undefined);
  }
}

function entryPath(runtime, id) {
  return `${paths(runtime).entries}/${id}.json`;
}

/** Read and validate a stored v1 document; missing, corrupt or future files are null. */
export async function readDocument(runtime, id) {
  if (!validStateId(id)) return null;
  const text = await runtime.readFile(entryPath(runtime, id));
  if (text === null) return null;
  const parsed = parseDocument(text);
  return parsed.ok ? parsed.doc : null;
}

/** Validate strictly and atomically write <entries>/<id>.json. */
export async function writeDocument(runtime, doc) {
  const checked = validateDocument(doc);
  if (!checked.ok) throw new Error(`invalid walkthrough document: ${checked.errors.join("; ")}`);
  const dir = paths(runtime).entries;
  await runtime.mkdirp(dir);
  await runtime.writeFile(`${dir}/${doc.id}.json`, serializeDocument(doc));
  return doc;
}

/** A legacy entry is a JSON object with a walkthrough and no `format` field. */
function parseLegacy(text) {
  if (text === null || text === undefined || text === "") return null;
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(value)) return null;
  if (value.format !== undefined) return null;
  if (!isObject(value.walkthrough) || !Array.isArray(value.walkthrough.parts)) return null;
  return value;
}

/** Whether a readable walkthrough (v1 document or legacy entry) is stored under `key`. */
export async function hasStoredEntry(runtime, key) {
  if (!validStateId(key)) return false;
  const text = await runtime.readFile(entryPath(runtime, key));
  if (text === null) return false;
  if (parseDocument(text).ok) return true;
  return parseLegacy(text) !== null;
}

// Coalesce rapid redraws while keeping long-running sessions current.
const touchedPaths = new WeakMap();

/** Refresh an entry's mtime at most once a minute. */
export async function touchDocument(runtime, id) {
  if (!validStateId(id)) return;
  const path = entryPath(runtime, id);
  let seen = touchedPaths.get(runtime);
  if (!seen) {
    seen = new Map();
    touchedPaths.set(runtime, seen);
  }
  const now = runtime.now();
  if (seen.has(path) && now - seen.get(path) < 60_000) return;
  if (seen.size >= MAX_ENTRIES) seen.delete(seen.keys().next().value);
  seen.set(path, now);
  try {
    await runtime.touch(path);
  } catch {
    seen.delete(path);
    // Touch is only an eviction hint; failing it must not break a read.
  }
}

/**
 * Drop the oldest entries beyond the count or byte cap, removing each evicted
 * document's comments directory too.
 * @returns {Promise<string[]>} evicted document ids, oldest first
 */
export async function evictDocuments(runtime, { maxEntries = MAX_ENTRIES, maxBytes = MAX_ENTRY_BYTES } = {}) {
  return await withLock(runtime, "evict", async () => {
    const dir = paths(runtime).entries;
    const names = (await runtime.readdir(dir)) ?? [];
    const entries = [];
    for (const name of names) {
      if (!name.endsWith(".json") || !validStateId(name.slice(0, -5))) continue;
      const path = `${dir}/${name}`;
      const stat = await runtime.stat(path);
      if (!stat || stat.isDirectory) continue;
      entries.push({ id: name.slice(0, -5), path, mtimeMs: stat.mtimeMs, size: stat.size });
    }
    entries.sort((a, b) => b.mtimeMs - a.mtimeMs || String(b.id).localeCompare(String(a.id)));

    const dropped = [];
    let kept = 0;
    let bytes = 0;
    let full = false;
    for (const entry of entries) {
      if (!full && kept < maxEntries && bytes + entry.size <= maxBytes) {
        kept += 1;
        bytes += entry.size;
      } else {
        full = true;
        dropped.push(entry);
      }
    }
    dropped.reverse();
    const evicted = [];
    for (const entry of dropped) {
      await runtime.remove(entry.path);
      await deleteComments(runtime, entry.id);
      evicted.push(entry.id);
    }
    return evicted;
  });
}

/** The last shown pointer for a place (repository top + source key), or null. */
export async function readPointer(runtime, place) {
  if (!validStateId(place)) return null;
  const value = await readJson(runtime, `${paths(runtime).pointers}/${place}.json`);
  return isObject(value) ? value : null;
}

/** Atomically write a place's pointer under a short per-place lock. */
export async function writePointer(runtime, place, pointer) {
  if (!validStateId(place)) throw new Error("invalid pointer id");
  const lockName = `pointer-${longHash(String(place))}`;
  await withLock(runtime, lockName, async () => {
    await writeJson(runtime, `${paths(runtime).pointers}/${place}.json`, pointer);
  });
}

async function pointAt(runtime, { top, sourceKey, key }) {
  const place = placeKey(top, sourceKey);
  const pointer = await readPointer(runtime, place);
  if (!pointer || pointer.key !== key || pointer.top !== top || pointer.source !== sourceKey) {
    await writePointer(runtime, place, { key, top, source: sourceKey });
  }
}

/**
 * Find the walkthrough to show for a diff: an exact v1 document or an exact
 * legacy entry (upgraded atomically), else the pointer's last shown document.
 * Pointer-only legacy entries are returned in memory and never written.
 * Malformed or future-version files are ignored.
 * @returns {Promise<{ doc: any, entry: any, exact: boolean } | null>}
 */
export async function findStoredWalkthrough(runtime, { top, sourceKey, key, diff, sourceMeta, now = runtime.now() }) {
  if (!validStateId(key)) return null;
  const entries = paths(runtime).entries;
  const text = await runtime.readFile(`${entries}/${key}.json`);

  if (text !== null) {
    const parsed = parseDocument(text);
    if (parsed.ok) {
      await touchDocument(runtime, key);
      await pointAt(runtime, { top, sourceKey, key });
      return { doc: parsed.doc, entry: documentEntry(parsed.doc), exact: true };
    }
    const legacy = parseLegacy(text);
    if (legacy) {
      const entry = { ...legacy, key, id: key };
      const doc = documentFromLegacy(entry, diff, sourceMeta, legacy.generatedAt ?? now);
      if (validateDocument(doc).ok) {
        await writeDocument(runtime, doc);
        await touchDocument(runtime, key);
        await pointAt(runtime, { top, sourceKey, key });
        await evictDocuments(runtime).catch(() => undefined);
        return { doc, entry: documentEntry(doc), exact: true };
      }
    }
  }

  const place = placeKey(top, sourceKey);
  const pointer = await readPointer(runtime, place);
  if (!pointer || !validStateId(pointer.key)) return null;
  // The exact file existed and was invalid or a future version: never fall
  // back to adopting that same file in memory.
  if (pointer.key === key && text !== null) return null;

  const lastText = await runtime.readFile(`${entries}/${pointer.key}.json`);
  if (lastText === null) return null;

  const lastParsed = parseDocument(lastText);
  if (lastParsed.ok) {
    await touchDocument(runtime, pointer.key);
    return { doc: lastParsed.doc, entry: documentEntry(lastParsed.doc), exact: false };
  }

  const legacy = parseLegacy(lastText);
  if (!legacy) return null;
  const entry = { ...legacy, key: pointer.key, id: pointer.key };
  const doc = documentFromLegacy(entry, diff, sourceMeta, legacy.generatedAt ?? now);
  if (!validateDocument(doc, { allowOutdated: true }).ok) return null;
  return { doc, entry: documentEntry(doc), exact: false };
}

/** The read marks of a repository as `{ "<path>:<digest>": ms }`. */
export async function loadRead(runtime, top) {
  const value = await readJson(runtime, `${paths(runtime).read}/${longHash(top)}.json`);
  return isObject(value) ? value : {};
}

/**
 * Merge this client's changes (`keys` in `mine`) over the marks on disk under a
 * per-repository lock, so concurrent writers keep each other's marks.
 * @returns {Promise<Record<string, number>>}
 */
export async function saveRead(runtime, top, mine, keys) {
  const lockName = `read-${longHash(top)}`;
  return await withLock(runtime, lockName, async () => {
    const disk = await loadRead(runtime, top);
    const merged = mergeRead(disk, mine ?? {}, keys ?? [], 5000);
    await writeJson(runtime, `${paths(runtime).read}/${longHash(top)}.json`, merged);
    return merged;
  });
}

/** Prompt-only reader preferences; missing file is "". */
export async function readPreferences(runtime) {
  return (await runtime.readFile(paths(runtime).preferences)) ?? "";
}

/** Atomically write prompt-only reader preferences. */
export async function writePreferences(runtime, text) {
  const p = paths(runtime);
  await runtime.mkdirp(p.data);
  await runtime.writeFile(p.preferences, String(text));
}

/** Shared defaults plus per-client Auto consent defaults. */
export function defaultConfig() {
  return {
    defaults: { language: null, backend: null, model: null },
    clients: {
      herdr: { autoLastTurn: true },
      claude: { autoLastTurn: false },
      codex: { autoLastTurn: false },
    },
  };
}

function normalizeConfig(raw) {
  const config = defaultConfig();
  if (!isObject(raw)) return config;
  if (isObject(raw.defaults)) {
    for (const key of ["language", "backend", "model"]) {
      const value = raw.defaults[key];
      if (value === null || typeof value === "string") config.defaults[key] = value;
    }
  }
  if (isObject(raw.clients)) {
    for (const client of ["herdr", "claude", "codex"]) {
      const value = raw.clients[client]?.autoLastTurn;
      if (typeof value === "boolean") config.clients[client].autoLastTurn = value;
    }
  }
  return config;
}

/** Load shared config defensively, filling missing or corrupt values with defaults. */
export async function loadConfig(runtime) {
  return normalizeConfig(await readJson(runtime, paths(runtime).config));
}

async function writeConfig(runtime, config) {
  await writeJson(runtime, paths(runtime).config, config);
}

/** Atomically save a complete shared config. */
export async function saveConfig(runtime, config) {
  const normalized = normalizeConfig(config);
  await withLock(runtime, "config", async () => writeConfig(runtime, normalized));
  return normalized;
}

function parseConfigValue(key, value) {
  if (BOOLEAN_CONFIG_KEYS.has(key)) {
    if (typeof value === "boolean") return value;
    if (value === "true") return true;
    if (value === "false") return false;
    throw new Error(`invalid value for ${key}: ${JSON.stringify(value)}`);
  }
  if (value === null || value === "null") return null;
  if (typeof value === "string" && value.length > 0) return value;
  throw new Error(`invalid value for ${key}: ${JSON.stringify(value)}`);
}

/**
 * Set one dotted config key under the config lock and return the full config.
 * Booleans accept boolean or "true"/"false"; nullable keys accept null/"null"
 * or a non-empty string.
 */
export async function setConfigValue(runtime, key, value) {
  if (!CONFIG_KEYS.has(key)) throw new Error(`unknown config key: ${key}`);
  const parsed = parseConfigValue(key, value);
  return await withLock(runtime, "config", async () => {
    const config = await loadConfig(runtime);
    const parts = key.split(".");
    if (parts[0] === "defaults") config.defaults[parts[1]] = parsed;
    else config.clients[parts[1]][parts[2]] = parsed;
    await writeConfig(runtime, config);
    return config;
  });
}

/**
 * Whether Auto-last-turn consent is on for a client: an explicit local boolean
 * wins, then the client's shared setting, then Herdr true / others false.
 */
export function autoConsent({ config, client, local } = {}) {
  if (typeof local === "boolean") return local;
  const configured = isObject(config) ? config.clients?.[client]?.autoLastTurn : undefined;
  if (typeof configured === "boolean") return configured;
  return client === "herdr";
}

/** Local choice when set, else shared choice when set, else the fallback. */
export function resolveDefault({ local, shared, fallback } = {}) {
  if (local !== null && local !== undefined) return local;
  if (shared !== null && shared !== undefined) return shared;
  return fallback;
}
