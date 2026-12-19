// The boundary between the pure core and a host: every filesystem, process,
// clock and notification effect goes through an injected Runtime. This module
// only defines the contract and small helpers built on top of it; it imports
// nothing from Node or a client.

/**
 * @typedef {object} Runtime
 * @property {(program: string, args: string[], opts?: { cwd?: string, env?: Record<string,string> }) => Promise<{ code: number, stdout: string, stderr: string }>} exec
 *   Runs a program; never rejects for a non-zero exit.
 * @property {(path: string) => Promise<string|null>} readFile Returns null when missing or unreadable.
 * @property {(path: string, text: string) => Promise<void>} writeFile Writes atomically (temp sibling + rename).
 * @property {(from: string, to: string) => Promise<void>} copyFile
 * @property {(path: string) => Promise<boolean>} mkdir Exclusive directory creation: true when created, false when it exists.
 * @property {(path: string) => Promise<void>} mkdirp
 * @property {(path: string) => Promise<void>} remove Removes a file or directory tree.
 * @property {(from: string, to: string) => Promise<void>} rename
 * @property {(path: string) => Promise<string[]|null>} readdir Null when missing or unreadable.
 * @property {(path: string) => Promise<{ mtimeMs: number, size: number, isDirectory: boolean }|null>} stat
 * @property {(path: string) => Promise<void>} touch
 * @property {() => string} home
 * @property {(name: string) => string|undefined} env
 * @property {() => number} now
 * @property {(ms: number) => Promise<void>} sleep
 * @property {(note: { title: string, body: string, level?: string }) => void} notify
 */

/** State ids must name a single child of their storage directory. */
export function validStateId(id) {
  return typeof id === "string" && id.length > 0 && id !== "." && id !== ".." && !/[\/\\\x00-\x1f]/.test(id);
}

let copyCounter = 0;

/** The parent directory of a path using either separator, without importing node:path. */
function parentOf(path) {
  const text = String(path);
  const slash = text.lastIndexOf("/");
  const back = text.lastIndexOf("\\");
  const cut = Math.max(slash, back);
  if (cut < 0) return ".";
  if (cut === 0) return text.slice(0, 1);
  return text.slice(0, cut);
}

/** The shared data directory: WALKTHROUGH_HOME when set, else ~/.walkthrough. */
export function dataDir(runtime) {
  const override = runtime.env("WALKTHROUGH_HOME");
  return override ? override : `${runtime.home()}/.walkthrough`;
}

/** The old Herdr mod's data directory, copied once and never modified. */
export function legacyDir(runtime) {
  return `${runtime.home()}/.herdr/walkthrough`;
}

/** Every canonical state path under the shared data directory. */
export function paths(runtime) {
  const data = dataDir(runtime);
  return {
    data,
    entries: `${data}/entries`,
    pointers: `${data}/pointers`,
    jobs: `${data}/jobs`,
    turns: `${data}/turns`,
    recorders: `${data}/recorders`,
    read: `${data}/read`,
    comments: `${data}/comments`,
    locks: `${data}/locks`,
    failed: `${data}/failed`,
    preferences: `${data}/preferences.md`,
    config: `${data}/config.json`,
    marker: `${data}/migrated-from-legacy.json`,
  };
}

/** Defensive JSON read: missing, empty or corrupt state is null, never a crash. */
export async function readJson(runtime, path) {
  const text = await runtime.readFile(path);
  if (text === null || text === undefined || text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Atomic JSON write through the runtime, creating the parent directory first. */
export async function writeJson(runtime, path, value) {
  await runtime.mkdirp(parentOf(path));
  await runtime.writeFile(path, JSON.stringify(value));
}

/**
 * Copy a file or directory tree. With `overwrite: false` (the migration
 * default) existing destination files are left untouched.
 */
export async function copyTree(runtime, from, to, { overwrite = false, staging } = {}) {
  const stat = await runtime.stat(from);
  if (!stat) return;
  if (!stat.isDirectory) {
    if (!overwrite && (await runtime.stat(to))) return;
    await runtime.mkdirp(parentOf(to));
    // Copy to a temporary file on the same filesystem and rename atomically so an interrupted copy
    // never leaves a partial file at the destination (which a retry would skip).
    copyCounter += 1;
    const temp = `${staging ? staging + "/copy" : to}.tmp-${Math.floor(runtime.now()).toString(36)}-${copyCounter.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    try {
      await runtime.copyFile(from, temp);
      await runtime.rename(temp, to);
    } catch (error) {
      try {
        await runtime.remove(temp);
      } catch {
        // Best effort cleanup of the incomplete temporary sibling.
      }
      throw error;
    }
    return;
  }
  await runtime.mkdirp(to);
  const names = (await runtime.readdir(from)) ?? [];
  for (const name of names) {
    await copyTree(runtime, `${from}/${name}`, `${to}/${name}`, { overwrite, staging });
  }
}

/** Remove a file or directory tree, ignoring a path that is already gone. */
export async function removeTree(runtime, path) {
  if (!(await runtime.stat(path))) return;
  await runtime.remove(path);
}
