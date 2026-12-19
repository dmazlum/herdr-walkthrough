// The Herdr adapter: a thin module over the shared core. All paths and state
// live under the canonical data directory (~/.walkthrough, or WALKTHROUGH_HOME);
// existing ~/.herdr/walkthrough state is copied once on first use.

import { exec, home, appHome, readTextFile, writeTextFile, notify } from "herdr";
import { buildHerdrRuntime } from "./runtime.js";
import { dataDir as sharedDataDir } from "./vendor/core/runtime.js";
import { ghError, worthReading, git } from "./vendor/core/sources.js";
import { SESSION_HEADS, parseSessionHeads, parsePiSession, parseCodexSession, parseOpencode, mergePrompts, inRepo } from "./vendor/core/agents.js";
import { TRANSCRIPTS, parseTranscript, projectSlug, jsonPath } from "./vendor/core/task.js";
import {
  ensureState,
  findStoredWalkthrough,
  hasStoredEntry,
  loadRead as coreLoadRead,
  saveRead as coreSaveRead,
  readPreferences as coreReadPreferences,
} from "./vendor/core/state.js";
import {
  listComments,
  createComment as coreCreateComment,
  editComment as coreEditComment,
  deleteComment as coreDeleteComment,
  deleteComments as coreDeleteComments,
} from "./vendor/core/comment-store.js";
import { documentEntry } from "./vendor/core/format.js";
import { readDiff as coreReadDiff, sourceMetaOf } from "./vendor/core/change.js";
import {
  programOf as coreProgramOf,
  backendVersion as coreBackendVersion,
  systemLocale as coreSystemLocale,
  keyFor,
  preparePrompt,
  promptChars,
  fits,
  jobOf as coreJobOf,
  startJob as coreStartJob,
  alive as coreAlive,
  finished as coreFinished,
  cancelJob as coreCancelJob,
  finishJob as coreFinishJob,
} from "./vendor/core/generation.js";
import {
  turnsFolder as coreTurnsFolder,
  startTurn as coreStartTurn,
  endTurn as coreEndTurn,
  claimRecorder as coreClaimRecorder,
  listTurns as coreListTurns,
  closeTurn as coreCloseTurn,
} from "./vendor/core/capture.js";
import { VERSION as UPDATE_VERSION } from "./vendor/core/update.js";

const runtime = buildHerdrRuntime({ exec, home, appHome, readTextFile, writeTextFile, notify });

export const dataDir = () => sharedDataDir(runtime);

export async function ensureDirs() {
  await ensureState(runtime);
}

/**
 * Puts text on the system clipboard. `exec` takes no input, so the text goes
 * through a file: pbcopy on macOS, else wl-copy or xclip.
 */
export async function copyText(text) {
  const path = `${dataDir()}/clipboard.md`;
  await runtime.writeFile(path, text);
  const r = await runtime.exec("sh", ["-c", COPY, "sh", path]);
  if (r.code !== 0) throw new Error((r.stderr || "No clipboard program found (pbcopy, wl-copy or xclip).").trim());
}

// The text is UTF-8, said so to each program: started from an app, pbcopy sees no UTF-8 locale
// and reads the bytes as Mac Roman, so "ş" or "日" land on the clipboard garbled.
const COPY = 'if command -v pbcopy >/dev/null; then LC_ALL=en_US.UTF-8 pbcopy < "$1"; elif command -v wl-copy >/dev/null; then wl-copy --type "text/plain;charset=utf-8" < "$1"; elif command -v xclip >/dev/null; then xclip -selection clipboard -target UTF8_STRING < "$1"; else echo "No clipboard program found (pbcopy, wl-copy or xclip)." >&2; exit 1; fi';

// GitHub refuses a comment longer than this.
export const MAX_COMMENT_CHARS = 65536;

/**
 * Posts text as a comment on a pull request, through a file like the clipboard.
 * @returns {Promise<string>} the comment's URL, as gh prints it
 */
export async function postComment(top, number, text) {
  if (text.length > MAX_COMMENT_CHARS) throw new Error(`It's too long for a GitHub comment (${text.length.toLocaleString("en")} characters; the limit is ${MAX_COMMENT_CHARS.toLocaleString("en")}).`);
  const path = `${dataDir()}/pr-comment.md`;
  await runtime.writeFile(path, text);
  const r = await runtime.exec("gh", ["pr", "comment", String(number), "--body-file", path], { cwd: top });
  if (r.code !== 0) {
    if (r.code === 127 || /\bENOENT\b|isn't installed|not installed|no such file or directory/i.test(r.stderr)) {
      throw new Error("The GitHub CLI (gh) isn't installed.");
    }
    throw new Error(ghError(r.stderr || r.stdout));
  }
  return (r.stdout ?? "").trim().split("\n").pop() ?? "";
}

/** The program a backend's runs start: pi through the PATH Herdr sees, else fnm's default alias. */
export const programOf = (backend) => coreProgramOf(runtime, backend);

/** Whether a backend's program can be started: its version, or null. */
export const backendVersion = (backend) => coreBackendVersion(runtime, backend);

/**
 * The diff of a source as it is now, parsed, with what the model would read.
 * @returns {Promise<any>}
 */
export const readDiff = (repo, source) => coreReadDiff(runtime, repo, source);

/** The key the walkthrough of this diff would have, in this model and language, under these preferences, matched against this task. */
export { keyFor, preparePrompt, promptChars, fits };

// Sessions read at once: enough to overlap the waits, few enough not to flood a busy machine.
const READ_AT_ONCE = 4;

/** `fn` over `items`, at most `limit` at a time, in order. */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// opencode's database is undocumented; a schema it no longer matches is said once, not silently read as no prompts.
let opencodeWarned = false;

/**
 * The sessions of agents without hooks (pi, codex, opencode) working in a
 * repository: what was typed into them since `since` (ms), oldest first, and
 * when any of them last wrote (`active`, ms; 0 when none did). Only session
 * files written since `since` are opened, and only those whose first line puts
 * them in this repository are read whole.
 * @returns {Promise<{ prompts: { at: number, text: string, session: string|null, agent: string }[], active: number }>}
 */
export async function agentSessions(top, since) {
  const minutes = String(Math.min(43_200, Math.max(1, Math.ceil((Date.now() - since) / 60_000) + 1)));
  const roots = { pi: `${runtime.home()}/.pi/agent/sessions`, codex: `${runtime.home()}/.codex/sessions` };
  const script = `${runtime.appHome()}/mods/walkthrough/vendor/core/opencode-prompts.py`;
  const [heads, oc] = await Promise.all([
    runtime.exec("sh", ["-c", SESSION_HEADS, minutes, roots.pi, roots.codex]),
    runtime.exec("python3", [script, top, String(Math.floor(since))]),
  ]);
  const mine = parseSessionHeads(heads?.stdout ?? "").filter((h) => inRepo(h.cwd, top))
    .map((h) => ({ ...h, agent: h.path.startsWith(`${roots.pi}/`) ? "pi" : "codex" }));
  const read = await mapLimit(mine, READ_AT_ONCE, async (h) => {
    const text = (await runtime.readFile(h.path)) ?? "";
    return h.agent === "pi" ? parsePiSession(text, { top, since, session: `pi:${h.path}` }) : parseCodexSession(text, { top, since, session: `codex:${h.path}` });
  });
  const opencode = parseOpencode(oc?.stdout ?? "", since);
  if (opencode.error && !opencodeWarned) {
    opencodeWarned = true;
    runtime.notify({ title: "Walkthrough", body: `Couldn't read opencode's sessions (its database may have changed): ${opencode.error}`, level: "warning" });
  }
  const active = Math.max(0, opencode.active, ...mine.map((h) => h.mtime));
  return { prompts: mergePrompts([...read, opencode.prompts]), active };
}

/**
 * What people typed into the agents working in a repository since `since`
 * (ms), oldest first: the task of a change made without the hooks that record
 * turns. Read from Claude Code's transcripts (its folder names the project by
 * its path; a session started in a subfolder counts too), and from pi, codex
 * and opencode sessions.
 */
export async function transcriptMessages(top, since) {
  // Claude Code shortens very long folder names; the prefix finds them, and each line's cwd decides.
  const prefix = projectSlug(top).slice(0, 120);
  const [claude, others] = await Promise.all([
    runtime.exec("sh", ["-c", TRANSCRIPTS, prefix, String(Math.floor(since / 1000)), jsonPath(top)]),
    agentSessions(top, since).catch(() => ({ prompts: [] })),
  ]);
  return mergePrompts([parseTranscript(claude?.stdout ?? "", { top, since }), others.prompts]);
}

/** The reader's own wishes for every walkthrough, or "". */
export const readPreferences = () => coreReadPreferences(runtime);

/**
 * Whether paths a folder watch reported can change a diff: anything but
 * node_modules, git's own bookkeeping (its index, HEAD and refs do count) and
 * files git ignores. A build or an install would otherwise re-read the diff
 * every second.
 */
export async function matters(top, paths, gitDir) {
  const candidates = worthReading(top, paths, gitDir);
  if (candidates === true) return true;
  if (!candidates.length) return false;
  const sample = candidates.slice(0, 200);
  const ignored = await git(runtime.exec, top, ["check-ignore", "--", ...sample]);
  // 1: none of them is ignored.
  if (ignored.code === 1) return true;
  if (!ignored.ok) return true;
  const out = new Set(ignored.out.split("\n").filter(Boolean));
  return sample.some((p) => !out.has(p)) || candidates.length > sample.length;
}

/**
 * What to show for a diff: the walkthrough written for exactly it, else the
 * last one shown here (older code, or another model or language).
 * @returns {Promise<{ entry: any, doc: any, exact: boolean } | null>}
 */
export async function findShown(repo, diff, key) {
  const found = await findStoredWalkthrough(runtime, {
    top: repo.top,
    sourceKey: diff.sk,
    key,
    diff,
    sourceMeta: diff.sourceMeta ?? sourceMetaOf(repo, { kind: String(diff.sk ?? "uncommitted").split(":")[0] }, diff),
  });
  if (!found) return null;
  return { entry: documentEntry(found.doc), doc: found.doc, exact: found.exact };
}

/** Whether a walkthrough with exactly this key is stored. */
export const hasEntry = (key) => hasStoredEntry(runtime, key);

/** Where the installed hook script is, for the settings snippet: the mod's own folder. */
// Under the home folder it is written from $HOME, as the README gives it: shorter, and the hook's shell expands it.
export const hookScript = () => {
  const path = `${runtime.appHome()}/mods/walkthrough/hooks/turn.sh`;
  return path.startsWith(`${runtime.home()}/`) ? `$HOME${path.slice(runtime.home().length)}` : path;
};

/** A repository's turns folder, named as hooks/turn.sh names it. Made here so it can be watched before the first turn. */
export const turnsFolder = (top) => coreTurnsFolder(runtime, top);

/**
 * A turn recorded by the walkthrough itself, for an agent with no hooks: the
 * working tree when its prompt was seen, in the format hooks/turn.sh writes
 * (id `<startedSeconds>-<random>`; `recorder=1` in start.meta tells it apart).
 */
export const startTurn = (folder, top, options = {}) => coreStartTurn(runtime, folder, top, options);

/**
 * Ends a turn the recorder started: the working tree now. `interrupted`: its
 * end wasn't seen (the next prompt came while it worked, or the walkthrough
 * was closed in the middle), as closeTurn marks one.
 */
export const endTurn = (top, turn, options = {}) => coreEndTurn(runtime, top, turn, options);

/**
 * Whether this window (`owner`) records a repository's turns: one walkthrough
 * per repository does, so two open on it don't record each prompt twice. The
 * claim is renewed on every look and lapses a minute after its window stops
 * renewing it (closed, or gone with Herdr).
 */
export const claimRecorder = (folder, owner) => coreClaimRecorder(runtime, folder, owner);

/** A repository's turns, newest first, each with where it ended (vendor/core/turns.js; `ends`: resolveEnds' options). */
export const listTurns = (folder, ends = {}) => coreListTurns(runtime, folder, ends);

/**
 * Ends a turn no Stop hook ended and whose agent has gone quiet (it was quit,
 * or stopped and left): its end is the working tree now, marked interrupted,
 * so it stops following later edits. A Stop hook arriving after all ends it again.
 */
export const closeTurn = (top, turn) => coreCloseTurn(runtime, top, turn);

/** The hunks read in a repository: { "<path>:<digest>": ms }, empty when none are. */
export const loadRead = (top) => coreLoadRead(runtime, top);

/**
 * Writes this window's marks (the `keys` it changed, as `read` has them) over
 * what is on disk now, so two clients on one repository keep each other's.
 * @returns {Promise<Record<string, number>>} the record as written
 */
export const saveRead = (top, read, keys) => coreSaveRead(runtime, top, read, keys);

/** Comments on a document, oldest first. */
export const loadComments = (docId) => listComments(runtime, docId);
export const createComment = (docId, comment) => coreCreateComment(runtime, docId, comment);
export const editComment = (docId, id, text) => coreEditComment(runtime, docId, id, text);
export const deleteComment = (docId, id) => coreDeleteComment(runtime, docId, id);
export const deleteComments = (docId) => coreDeleteComments(runtime, docId);

/** The running or finished-but-unread job of a repository and source, or null. */
export const jobOf = (repo, sk) => coreJobOf(runtime, repo, sk);

/** Starts a generation in the background and returns its job. */
export async function startJob(repo, diff, { key, model, language, prompt, source, auto = false, before = [], task = null }) {
  return await coreStartJob(runtime, repo, diff, {
    key,
    model,
    language,
    prompt,
    source,
    sourceMeta: diff.sourceMeta ?? sourceMetaOf(repo, source, diff),
    auto,
    before,
    task,
    tool: "herdr",
    version: UPDATE_VERSION,
  });
}

/**
 * Whether a job's run is still going (a reboot leaves a job with no
 * answer and no process). The pid is read once and kept on the job.
 */
export const alive = (job) => coreAlive(runtime, job);

/** The cheap look taken every second: the job, finished, once its code is there; else null. */
export const finished = (job) => coreFinished(runtime, job);

export const cancelJob = (job) => coreCancelJob(runtime, job);

/**
 * A finished job → a stored walkthrough entry (and the pointer at it). The job's
 * folder goes either way; a failure is thrown with the reason. Two clients on
 * one repository both see the answer arrive: the folder is claimed by renaming
 * it (atomic), and the client that loses gets null and simply reads again.
 */
export async function finishJob(job) {
  const doc = await coreFinishJob(runtime, job);
  return doc ? documentEntry(doc) : null;
}

/** The system's preferred language (macOS), for the first walkthrough. */
export const systemLocale = () => coreSystemLocale(runtime);
