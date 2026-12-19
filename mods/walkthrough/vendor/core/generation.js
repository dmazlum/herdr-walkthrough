// Preparing, starting, polling, finishing and cancelling a background agent
// run. Every host effect (files, processes, clock) goes through the Runtime;
// persistent documents and pointers go through state.js.

import { buildPrompt } from "./prompt.js";
import { schemaFor, normalize, PROMPT_VERSION } from "./walkthrough.js";
import { cacheKey, codeKey, placeKey, deadline, MAX_PROMPT_CHARS } from "./cache.js";
import { VERSION } from "./update.js";
import { jobScript, readOutcome, isRunCommand, backendOf, modelOf } from "./job.js";
import { taskKey, taskCacheKey } from "./task.js";
import { snapshotDiff, buildDocument } from "./format.js";
import { paths, readJson, removeTree } from "./runtime.js";
import { ensureState, withLock, writeDocument, writePointer, evictDocuments } from "./state.js";

/** Files that changed but whose contents aren't sent: generated ones, and ones not read (too many or too large), with why. */
export function unseenFiles(diff) {
  return [
    ...(diff.generatedPaths ?? []).map((path) => ({ path, why: "generated" })),
    ...(diff.unread ?? []).map((u) => ({ path: u.path, why: u.why || "not read" })),
  ];
}

/** The prompt that would be sent, to size it before anything is spent. */
export function preparePrompt(diff, { language, previous, preferences = "", task = null }) {
  const unseen = unseenFiles(diff);
  const listed = unseen.length
    ? "\n\nFiles changed whose contents were not sent (include them and their limited visibility in recap; never describe their contents):\n"
      + unseen.map((f) => `${JSON.stringify(f.path)} (${f.why})`).join("\n")
    : "";
  return buildPrompt({
    digest: diff.text + listed,
    fileCount: diff.fileCount,
    hunkCount: diff.hunkCount,
    what: diff.what,
    language,
    previous,
    preferences,
    task,
  });
}

export const promptChars = (p) => p.system.length + p.prompt.length;
export const fits = (p) => promptChars(p) <= MAX_PROMPT_CHARS;

/** The key the walkthrough of this diff would have, in this model and language, under these preferences, matched against this task. */
export const keyFor = (repo, diff, model, language, preferences = "", task = null) =>
  cacheKey({ top: repo.top, source: diff.sk, model, language, preferences, files: diff.files, task: taskCacheKey(task) });

/** The program a backend's runs start: pi through the PATH the runtime sees, else fnm's default alias. */
export async function programOf(runtime, backend) {
  if (backendOf(backend).key !== "pi") return "claude";
  const r = await runtime.exec(
    "sh",
    ["-c", 'command -v pi 2>/dev/null || printf %s "$HOME/.local/share/fnm/aliases/default/bin/pi"'],
    { env: { HOME: runtime.home() } },
  ).catch(() => null);
  return (r?.stdout ?? "").trim().split("\n")[0] || "pi";
}

/** Whether a backend's program can be started: its version, or null. */
export async function backendVersion(runtime, backend) {
  try {
    const r = await runtime.exec(await programOf(runtime, backend), ["--version"], { env: { HOME: runtime.home() } });
    return r.code === 0 ? r.stdout.trim() : null;
  } catch {
    return null;
  }
}

/** The system's preferred language (macOS), else LC_ALL/LANG from the runtime, for the first walkthrough. */
export async function systemLocale(runtime) {
  const r = await runtime.exec("defaults", ["read", "-g", "AppleLanguages"]).catch(() => null);
  const first = /"?([A-Za-z]{2}[-_A-Za-z]*)"?/.exec(r?.stdout ?? "")?.[1];
  if (first) return first;
  const lc = runtime.env("LC_ALL");
  if (lc) return lc;
  return runtime.env("LANG") ?? "";
}

/** The job slot folder for a repository and source key. */
export function jobDir(runtime, repo, sk) {
  return `${paths(runtime).jobs}/${placeKey(repo.top, sk)}`;
}

/** The running or finished-but-unread job of a repository and source, or null. */
export async function jobOf(runtime, repo, sk) {
  const dir = jobDir(runtime, repo, sk);
  const meta = await readJson(runtime, `${dir}/meta.json`);
  if (!meta) return null;
  const code = await runtime.readFile(`${dir}/code`);
  return { dir, meta, done: code !== null, code };
}

/**
 * The pid a job folder recorded, only while it is still that folder's run. After a reboot the number can belong to anything; it is never signalled
 * on the strength of the file alone.
 */
async function runPid(runtime, dir, known = null) {
  const pid = known ?? (await runtime.readFile(`${dir}/pid`))?.trim();
  if (!pid || !/^\d+$/.test(pid)) return null;
  // pi rewrites its process title (ps shows only "pi"): the start time run.sh
  // recorded tells whether the number is still that process.
  const started = (await runtime.readFile(`${dir}/started`))?.trim();
  const ps = await runtime.exec("ps", ["-o", "lstart=", "-p", pid]).catch(() => null);
  const now = ps?.code === 0 ? String(ps.stdout ?? "").trim() : "";
  if (!now) return null;
  if (started) return now.replace(/\s+/g, " ") === started.replace(/\s+/g, " ") ? pid : null;
  const r = await runtime.exec("ps", ["-o", "command=", "-p", pid]).catch(() => null);
  return r?.code === 0 && isRunCommand(r.stdout) ? pid : null;
}

async function stopRun(runtime, dir) {
  const pid = await runPid(runtime, dir);
  if (pid) await runtime.exec("kill", [pid]).catch(() => undefined);
}

/** Remove a job folder, retrying briefly while a just-killed runner finishes writing. */
async function removeDir(runtime, path) {
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      await runtime.remove(path);
      return;
    } catch (error) {
      if (!(await runtime.stat(path))) return;
      if (attempt === 9) throw error;
      await runtime.sleep(25);
    }
  }
}

/** Starts a generation in the background and returns its job. */
export async function startJob(runtime, repo, diff, {
  key,
  model,
  language,
  prompt,
  source,
  sourceMeta = diff.sourceMeta,
  auto = false,
  before = [],
  task = null,
  tool = "walkthrough",
  version = VERSION,
}) {
  // The model decides the backend: its key is unique across them (job.js).
  const { backend, model: runModel } = modelOf(model);
  await ensureState(runtime);
  const place = placeKey(repo.top, diff.sk);
  return await withLock(runtime, `slot-${place}`, async () => {
    const dir = jobDir(runtime, repo, diff.sk);
    // A run still going there (another client started it) is stopped, not orphaned.
    await stopRun(runtime, dir);
    await removeDir(runtime, dir);
    await runtime.mkdirp(dir);
    const started = runtime.now();
    const generator = {
      tool,
      version,
      backend,
      model: modelOf(model).key ?? model,
      language,
      promptVersion: PROMPT_VERSION,
    };
    const meta = {
      key,
      code: codeKey(diff.files),
      model,
      backend,
      language,
      top: repo.top,
      source,
      sourceMeta,
      sk: diff.sk,
      started,
      deadline: started + deadline(diff.hunkCount),
      idByAlias: diff.idByAlias,
      digestFiles: [...diff.digestFiles, ...unseenFiles(diff).map(({ path }) => ({ path, aliases: [] }))],
      hunkCount: diff.hunkCount,
      auto,
      before,
      generator,
      // Kept with the job only: where its task came from, its raw text/context,
      // and the key that tells when the task has changed since.
      task: task ? {
        from: task.from,
        label: task.label,
        short: task.short,
        text: task.text,
        context: task.context ?? "",
        key: taskKey(task),
      } : null,
    };
    const schema = schemaFor(Boolean(task));
    // Claude Code holds the answer to the schema (--json-schema). pi can't, so the schema goes in its
    // system prompt and the answer is parsed from text.
    const system = backend === "pi"
      ? `${prompt.system}\n\nAnswer with ONE JSON object that matches this JSON Schema exactly, and nothing else:\n${JSON.stringify(schema)}`
      : prompt.system;
    await runtime.writeFile(`${dir}/diff.json`, JSON.stringify(snapshotDiff(diff)));
    await runtime.writeFile(`${dir}/system.txt`, system);
    await runtime.writeFile(`${dir}/prompt.txt`, prompt.prompt);
    await runtime.writeFile(`${dir}/schema.json`, JSON.stringify(schema));
    await runtime.writeFile(`${dir}/run.sh`, jobScript(backend));
    await runtime.writeFile(`${dir}/meta.json`, JSON.stringify(meta));
    // Detached: exec returns at once, and the run outlives this window.
    // run.sh stops the run itself at the deadline, so a hung run ends even with no window open.
    const seconds = String(Math.ceil((meta.deadline - meta.started) / 1000));
    const launched = await runtime.exec(
      "sh",
      ["-c", 'nohup sh "$0" "$1" "$2" "$3" >/dev/null 2>&1 &', `${dir}/run.sh`, await programOf(runtime, backend), runModel, seconds],
      { env: { HOME: runtime.home() } },
    );
    if (launched.code !== 0) {
      await removeDir(runtime, dir);
      throw new Error((launched.stderr || launched.stdout || `sh exited with ${launched.code}`).trim());
    }
    return { dir, meta, done: false, code: null };
  });
}

/**
 * Whether a job's run is still going (a reboot leaves a job with no
 * answer and no process). The pid is read once and kept on the job.
 */
export async function alive(runtime, job) {
  job.pid ??= (await runtime.readFile(`${job.dir}/pid`))?.trim() || null;
  if (!job.pid) return runtime.now() - job.meta.started < 10_000; // not started yet
  if (await runPid(runtime, job.dir, job.pid)) return true;
  // run.sh writes pid, then started, just after the launch: a run isn't given up in between.
  return runtime.now() - job.meta.started < 15_000;
}

/** The cheap look taken every second: the job, finished, once its code is there; else null. */
export async function finished(runtime, job) {
  const code = await runtime.readFile(`${job.dir}/code`);
  return code === null ? null : { ...job, done: true, code };
}

export async function cancelJob(runtime, job) {
  await stopRun(runtime, job.dir);
  await removeDir(runtime, job.dir);
}

/** A failed job's files (out, err, code, meta) are kept for a day, to see why; older ones go. */
const FAILED_TTL_MS = 24 * 60 * 60 * 1000;

async function pruneFailed(runtime, rootFailed, keepName = null) {
  const names = (await runtime.readdir(rootFailed)) ?? [];
  for (const name of names) {
    if (name === keepName) continue;
    const path = `${rootFailed}/${name}`;
    const stat = await runtime.stat(path);
    if (stat && runtime.now() - stat.mtimeMs > FAILED_TTL_MS) {
      await removeTree(runtime, path).catch(() => undefined);
    }
  }
}

export async function keepFailedJob(runtime, place, claimed) {
  if (!(await runtime.stat(claimed))) return null;
  const rootFailed = paths(runtime).failed;
  await runtime.mkdirp(rootFailed).catch(() => undefined);
  const name = `${place}-${runtime.now().toString(36)}`;
  const to = `${rootFailed}/${name}`;
  try {
    await runtime.rename(claimed, to);
  } catch {
    await removeDir(runtime, claimed).catch(() => undefined);
    return null;
  }
  await pruneFailed(runtime, rootFailed, name).catch(() => undefined);
  return to;
}

/**
 * A finished job -> a stored walkthrough document (and the pointer at it). The
 * job's folder goes either way; a failure is thrown with the reason. Two
 * clients that both see the answer arrive claim the folder by renaming it
 * (atomic); the one that loses gets null and simply reads again.
 */
export async function finishJob(runtime, job) {
  const claimed = `${job.dir}.taken-${runtime.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  try {
    await runtime.rename(job.dir, claimed);
  } catch {
    return null;
  }
  let doc;
  try {
    const read = async (name) => (await runtime.readFile(`${claimed}/${name}`)) ?? "";
    const code = job.code ?? (await runtime.readFile(`${claimed}/code`));
    const { raw, cost } = readOutcome({
      backend: job.meta.backend,
      out: await read("out.json"),
      err: await read("err.txt"),
      code,
    });
    const walkthrough = normalize(raw, job.meta.idByAlias, job.meta.digestFiles, { asks: Boolean(job.meta.task) });
    const diff = await readJson(runtime, `${claimed}/diff.json`);
    if (!diff) throw new Error("The job's diff snapshot is missing.");
    const { key, top, sk, sourceMeta, before, generator } = job.meta;
    doc = buildDocument({
      id: key,
      createdAt: new Date(runtime.now()).toISOString(),
      generator,
      source: sourceMeta,
      task: job.meta.task ?? null,
      diff,
      walkthrough,
      before: before ?? [],
      cost,
    });
    await ensureState(runtime);
    await writeDocument(runtime, doc);
    await writePointer(runtime, placeKey(top, sk), { key, top, source: sk });
  } catch (e) {
    // A failure leaves the job's folder for a day, to see why.
    const kept = await keepFailedJob(runtime, job.dir.split("/").pop(), claimed);
    if (kept) e.message = `${e.message} · files in ${kept}`;
    throw e;
  }
  // Maintenance cannot invalidate an already committed document and pointer.
  await evictDocuments(runtime).catch(() => undefined);
  // The document is stored: a folder that won't go is only left behind, never a failed job.
  await removeDir(runtime, claimed).catch(() => undefined);
  return doc;
}
