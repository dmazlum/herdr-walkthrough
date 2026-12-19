// Turn capture over the Runtime: snapshot the working tree before and after an
// agent turn into a repository's turns folder, list the turns, lease recording
// to one client, and freeze a turn whose end was never seen.

import { turnsKey, snapshotTree } from "./sources.js";
import { parseListing, resolveEnds, RECORD, FILE } from "./turns.js";
import { longHash } from "./hash.js";
import { paths } from "./runtime.js";
import { withLock } from "./state.js";

const RECORDER_LEASE_MS = 60_000;

/** The root folder of every repository's turns. */
export function turnsRoot(runtime) {
  return paths(runtime).turns;
}

/** A repository's turns folder, named as hooks/turn.sh names it. Made here so it can be watched before the first turn. */
export async function turnsFolder(runtime, top) {
  const key = await turnsKey(runtime.exec, top);
  if (!key) return null;
  const dir = `${turnsRoot(runtime)}/${key}`;
  await runtime.mkdirp(dir).catch(() => undefined);
  return dir;
}

/**
 * A turn recorded by the walkthrough itself, for an agent with no hooks: the
 * working tree when its prompt was seen, in the format hooks/turn.sh writes
 * (id `<startedSeconds>-<random>`; `recorder=1` in start.meta tells it apart).
 */
export async function startTurn(runtime, folder, top, { prompt, session = null, started = runtime.now() } = {}) {
  if (!folder) return null;
  let id, dir, snap;
  const suffix = Math.floor(Math.random() * 90000 + 10000);
  try {
    for (let attempt = 0; attempt < 32; attempt++) {
      id = `${Math.floor(started / 1000)}-${suffix + attempt}`;
      if (await runtime.mkdir(`${folder}/${id}`)) {
        dir = `${folder}/${id}`;
        break;
      }
    }
    if (!dir) return null;
    await runtime.mkdirp(`${dir}/objects`);
    snap = await snapshotTree(runtime.exec, top, { index: `${dir}/index`, objects: `${dir}/objects` });
    await runtime.writeFile(`${dir}/start.json`, JSON.stringify({
      prompt,
      session_id: session,
      cwd: top,
      hook_event_name: "UserPromptSubmit",
    }));
    await runtime.writeFile(`${dir}/start.big`, snap.big.map((p) => `${p}\n`).join(""));
    // Written last: a turn is listed once its start.meta names a tree.
    await runtime.writeFile(
      `${dir}/start.meta`,
      `tree=${snap.tree}\nstarted=${Math.floor(started / 1000)}\nsession=${session ?? ""}\nrecorder=1\n`,
    );
    return { id, dir, started, session };
  } catch {
    if (dir) await runtime.remove(dir).catch(() => undefined);
    return null;
  }
}

/**
 * Ends a turn the recorder started: the working tree now. `interrupted`: its
 * end wasn't seen (the next prompt came while it worked, or the walkthrough
 * was closed in the middle), as closeTurn marks one.
 */
export async function endTurn(runtime, top, turn, { interrupted = false } = {}) {
  if (!turn?.dir) return;
  const { tree, big } = await snapshotTree(runtime.exec, top, {
    index: `${turn.dir}/now.index`,
    objects: `${turn.dir}/objects`,
  });
  await runtime.writeFile(`${turn.dir}/end.big`, big.map((p) => `${p}\n`).join(""));
  await runtime.writeFile(
    `${turn.dir}/end.meta`,
    `tree=${tree}\nended=${Math.floor(runtime.now() / 1000)}\n${interrupted ? "interrupted=1\n" : ""}`,
  );
}

/**
 * Whether this window (`owner`) records a repository's turns: one walkthrough
 * per repository does, so two open on it don't record each prompt twice. The
 * claim is renewed on every look and lapses a minute after its window stops
 * renewing it (closed, or its client has gone).
 */
export async function claimRecorder(runtime, folder, owner) {
  if (!folder) return false;
  const key = longHash(folder);
  const lock = `${paths(runtime).recorders}/${key}`;
  const ownerPath = `${lock}/owner`;
  try {
    return await withLock(runtime, `recorder-${key}`, async () => {
      const current = await runtime.readFile(ownerPath);
      if (current !== owner) {
        const lease = await runtime.stat(ownerPath) ?? await runtime.stat(lock);
        if (lease && runtime.now() - lease.mtimeMs < RECORDER_LEASE_MS) return false;
        await runtime.mkdirp(lock);
        await runtime.writeFile(ownerPath, owner);
      }
      await runtime.touch(ownerPath);
      return true;
    });
  } catch {
    return false;
  }
}

// Match the hook's head -c limit without splitting a UTF-8 code point.
function promptHead(text) {
  let bytes = 0, end = 0;
  for (const char of text) {
    const cp = char.codePointAt(0);
    bytes += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
    if (bytes > 65536) break;
    end += char.length;
  }
  return text.slice(0, end);
}

/** A repository's turns, newest first, each with where it ended (turns.js; `ends`: resolveEnds' options). */
export async function listTurns(runtime, folder, ends = {}) {
  if (!folder) return [];
  const names = (await runtime.readdir(folder)) ?? [];
  let listing = "";
  for (const name of names) {
    if (!/^\d+-\d+$/.test(name)) continue;
    const dir = `${folder}/${name}`;
    listing += `${RECORD}${name}\n`;
    for (const file of ["start.meta", "end.meta", "start.big", "end.big"]) {
      const text = await runtime.readFile(`${dir}/${file}`);
      if (text !== null) listing += `${FILE}${file}\n${text}`;
    }
    const startJson = await runtime.readFile(`${dir}/start.json`);
    if (startJson !== null) listing += `${FILE}start.json\n${promptHead(startJson)}`;
  }
  return resolveEnds(parseListing(listing, folder), { now: runtime.now(), ...ends });
}

/**
 * Ends a turn no Stop hook ended and whose agent has gone quiet (it was quit,
 * or stopped and left): its end is the working tree now, marked interrupted,
 * so it stops following later edits. A Stop hook arriving after all ends it again.
 */
export async function closeTurn(runtime, top, turn) {
  await endTurn(runtime, top, turn, { interrupted: true });
}
