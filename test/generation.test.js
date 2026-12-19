import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildDigest } from "../packages/core/src/digest.js";
import { PROMPT_VERSION } from "../packages/core/src/walkthrough.js";
import { placeKey, MAX_PROMPT_CHARS } from "../packages/core/src/cache.js";
import { taskKey } from "../packages/core/src/task.js";
import { paths, readJson } from "../packages/core/src/runtime.js";
import { readDocument, readPointer } from "../packages/core/src/state.js";
import { sourceMetaOf, readDiff } from "../packages/core/src/change.js";
import {
  unseenFiles,
  preparePrompt,
  promptChars,
  fits,
  keyFor,
  programOf,
  backendVersion,
  jobDir,
  jobOf,
  startJob,
  alive,
  finished,
  cancelJob,
  finishJob,
  keepFailedJob,
} from "../packages/core/src/generation.js";
import { MAX_UNTRACKED_BYTES, describe, sourceLabel } from "../packages/core/src/sources.js";
import { makeTempRuntime } from "./helpers/temp-runtime.js";

const patch = `diff --git a/a.txt b/a.txt
index 1111111..2222222 100644
--- a/a.txt
+++ b/a.txt
@@ -1 +1 @@
-one
+two
`;

const fakeClaude = `#!/bin/sh
cat <<'JSON'
{"type":"result","subtype":"success","is_error":false,"result":"","structured_output":{"title":"Change a","summary":"One line changed.","recap":{"changes":[],"other":[],"architecture":{"description":"","mermaid":""}},"contracts":[],"parts":[{"title":"Work","blurb":"","steps":[{"title":"Edit a","text":"a changed from one to two.","hunks":["h1"],"weight":"key","notes":[]}]}],"skipped":[]},"total_cost_usd":0.002}
JSON
`;

const fakeClaudeSlow = `#!/bin/sh
sleep 1
${fakeClaude.slice(fakeClaude.indexOf("\n") + 1)}`;

async function tempWithClaude({ slow = false } = {}) {
  const env = {};
  const { runtime, home, dirs, cleanup } = await makeTempRuntime({ env });
  const claude = join(dirs.bin, "claude");
  await writeFile(claude, slow ? fakeClaudeSlow : fakeClaude);
  await chmod(claude, 0o755);
  env.PATH = `${dirs.bin}:${process.env.PATH ?? ""}`;
  return { runtime, home, dirs, cleanup };
}

function sample() {
  const digest = buildDigest([{ scope: "working", patch }]);
  const diff = { ...digest, unread: [], sk: "uncommitted", what: "Uncommitted local changes." };
  const repo = { top: "/synthetic/repo", name: "repo", branch: "main" };
  const source = { kind: "uncommitted" };
  const sourceMeta = {
    kind: "uncommitted",
    key: "uncommitted",
    label: "Uncommitted local changes.",
    repoName: "repo",
    base: null,
    head: null,
  };
  return { digest, diff, repo, source, sourceMeta };
}

test("sourceMetaOf carries portable source fields and never repo.top", () => {
  const repo = { top: "/synthetic/repo", name: "repo", branch: "main" };
  assert.deepEqual(
    sourceMetaOf(repo, { kind: "uncommitted" }, { sk: "uncommitted", what: "Uncommitted local changes." }),
    { kind: "uncommitted", key: "uncommitted", label: "Uncommitted local changes.", repoName: "repo", base: null, head: null },
  );
  assert.deepEqual(
    sourceMetaOf(repo, { kind: "branch", base: "main" }, { sk: "branch:main...main", what: "branch" }),
    { kind: "branch", key: "branch:main...main", label: "branch", repoName: "repo", base: "main", head: "main" },
  );
  assert.deepEqual(
    sourceMetaOf(repo, { kind: "branch", base: "main", head: "feature" }, { sk: "branch:main...feature", what: "branch" }),
    { kind: "branch", key: "branch:main...feature", label: "branch", repoName: "repo", base: "main", head: "feature" },
  );
  assert.deepEqual(
    sourceMetaOf(repo, { kind: "commit", hash: "abc123" }, { sk: "commit:abc123", what: "commit" }),
    { kind: "commit", key: "commit:abc123", label: "commit", repoName: "repo", base: null, head: "abc123" },
  );
  assert.deepEqual(
    sourceMetaOf(repo, { kind: "pr", number: 4, base: "main", head: "fix" }, { sk: "pr:4", what: "pr" }),
    { kind: "pr", key: "pr:4", label: "pr", repoName: "repo", base: "main", head: "fix" },
  );
  assert.equal(JSON.stringify(sourceMetaOf(repo, { kind: "uncommitted" }, { sk: "uncommitted", what: "x" })).includes(repo.top), false);
  // The fallback key and label come from sourceKey/describe when diff fields are absent.
  assert.equal(sourceMetaOf(repo, { kind: "staged" }, {}).key, "staged");
  assert.match(sourceMetaOf(repo, { kind: "staged" }, {}).label, /Staged changes/);
  const turn = { kind: "turn", id: "t1", prompt: "Delete /Users/alice/secrets and the token sk-123", endTree: "abc" };
  const turnMeta = sourceMetaOf(repo, turn, { sk: "turn:t1", what: describe(turn, repo) });
  assert.equal(turnMeta.label, sourceLabel(turn, repo));
  assert.doesNotMatch(JSON.stringify(turnMeta), /Delete|secrets|sk-123|alice/);
});

test("sourceMetaOf keeps path-like tokens in PR titles and commit subjects, but never repo.top or home paths", () => {
  const repo = { top: "/Users/alice/work/repo", name: "repo", branch: "main" };
  const commit = sourceMetaOf(repo, { kind: "commit", hash: "abc123def456", subject: "Add /health endpoint, fix redirect to /login" }, {});
  assert.equal(commit.label, "Commit abc123def456 (\"Add /health endpoint, fix redirect to /login\"), against its first parent.");
  const pr = sourceMetaOf(repo, { kind: "pr", number: 7, title: "Use ~/.config for settings (see /api/v2)", head: "fix", base: "main" }, {});
  assert.match(pr.label, /Use ~\/\.config for settings \(see \/api\/v2\)/);
  const leaky = sourceMetaOf(repo, { kind: "pr", number: 8, title: "Move /Users/alice/work/repo/src into /Users/alice/x", head: "fix", base: "main" }, {});
  assert.doesNotMatch(JSON.stringify(leaky), /alice|work\/repo/);
  assert.equal(JSON.stringify(leaky).includes(repo.top), false);
});

test("readDiff returns the digest with unread pseudo-files, sk, what and sourceMeta", async (t) => {
  const { runtime, cleanup } = await tempWithClaude();
  t.after(cleanup);
  const top = await mkdtemp(join(tmpdir(), "walkthrough-readdiff-"));
  t.after(async () => { const { rm } = await import("node:fs/promises"); await rm(top, { recursive: true, force: true }); });
  await mkdir(join(top, "sub"));
  await runtime.exec("git", ["init", "-q", "-b", "main"], { cwd: top });
  await runtime.exec("git", ["config", "user.email", "t@t"], { cwd: top });
  await runtime.exec("git", ["config", "user.name", "t"], { cwd: top });
  await writeFile(join(top, "a.txt"), "one\n");
  await runtime.exec("git", ["add", "-A"], { cwd: top });
  await runtime.exec("git", ["commit", "-qm", "first"], { cwd: top });
  await writeFile(join(top, "a.txt"), "two\n");
  await writeFile(join(top, "big.log"), "x".repeat(MAX_UNTRACKED_BYTES + 10));

  const repo = { top, name: "repo", branch: "main" };
  const diff = await readDiff(runtime, repo, { kind: "uncommitted" });
  assert.deepEqual(diff.unread, [{ path: "big.log", why: "Not read: larger than 1 MB." }]);
  assert.equal(diff.sk, "uncommitted");
  assert.match(diff.what, /Uncommitted local changes/);
  assert.deepEqual(diff.sourceMeta, {
    kind: "uncommitted",
    key: "uncommitted",
    label: diff.what,
    repoName: "repo",
    base: null,
    head: null,
  });
  assert.equal(JSON.stringify(diff.sourceMeta).includes(top), false);
  const pseudo = diff.files.find((f) => f.path === "big.log");
  assert.deepEqual(pseudo, {
    path: "big.log",
    oldPath: null,
    status: "added",
    binary: false,
    scope: "unread",
    hunks: [],
    generated: false,
    unread: "Not read: larger than 1 MB.",
  });
  assert.ok(diff.text.includes("=== a.txt"));
  assert.equal(typeof diff.idByAlias.h1, "string");
  assert.equal(diff.hunkCount, 1);
});

test("preparePrompt includes unforeseen files for generated and unread paths, and prompt sizing works", () => {
  const { diff } = sample();
  const base = preparePrompt(diff, { language: "en", previous: null });
  const withUnread = preparePrompt({ ...diff, unread: [{ path: "big.log", why: "Not read: larger than 1 MB." }] }, { language: "en", previous: null });
  const withGenerated = preparePrompt({ ...diff, generatedPaths: ["gen.js"] }, { language: "en", previous: null });
  assert.notEqual(withUnread.prompt, base.prompt);
  assert.notEqual(withGenerated.prompt, base.prompt);
  assert.match(withUnread.prompt, /"big\.log" \(Not read: larger than 1 MB\.\)/);
  assert.match(withGenerated.prompt, /"gen\.js" \(generated\)/);
  assert.deepEqual(unseenFiles({ ...diff, generatedPaths: ["gen.js"], unread: [{ path: "u", why: "" }] }), [
    { path: "gen.js", why: "generated" },
    { path: "u", why: "not read" },
  ]);
  assert.equal(promptChars(base), base.system.length + base.prompt.length);
  assert.equal(fits(base), true);
  assert.equal(fits({ system: "x".repeat(MAX_PROMPT_CHARS + 1), prompt: "" }), false);
});

test("keyFor matches the legacy cache key", () => {
  const { diff, repo } = sample();
  const task = { from: "own", label: "Your own words", short: "yours", about: "x", text: "Do it", context: "" };
  const key = keyFor(repo, diff, "haiku", "en");
  assert.equal(typeof key, "string");
  assert.match(key, /^[0-9a-f]+$/);
  assert.equal(key, keyFor(repo, diff, "haiku", "en", "", null));
  assert.notEqual(key, keyFor(repo, diff, "haiku", "fr"));
  assert.notEqual(key, keyFor(repo, diff, "haiku", "en", "", task));
});

test("programOf and backendVersion resolve backends through the runtime", async (t) => {
  const { runtime, dirs, cleanup } = await tempWithClaude();
  t.after(cleanup);
  assert.equal(await programOf(runtime, "claude"), "claude");
  // A `--version` response is trimmed, and a missing program is null.
  const fake = `#!/bin/sh
echo "pi 1.2.3"
`;
  const program = join(dirs.bin, "pi");
  await writeFile(program, fake);
  await chmod(program, 0o755);
  assert.equal(await programOf(runtime, "pi"), join(dirs.bin, "pi"));
  assert.equal(await backendVersion(runtime, "pi"), "pi 1.2.3");
  assert.equal(await backendVersion({ ...runtime, exec: async () => ({ code: 127, stdout: "", stderr: "missing" }) }, "claude"), null);
});

test("startJob writes the job, finishJob stores and validates a v1 document, and a second finish is null", async (t) => {
  const { runtime, home, cleanup } = await tempWithClaude();
  t.after(cleanup);
  const { diff, repo, source, sourceMeta } = sample();
  const task = {
    from: "own",
    label: "Your own words",
    short: "yours",
    about: "the reader's own description of what the change should do",
    text: "secret task text",
    context: "secret context",
  };
  const key = keyFor(repo, diff, "haiku", "en", "", task);
  const prompt = preparePrompt(diff, { language: "en", previous: null, task });
  const job = await startJob(runtime, repo, diff, {
    key,
    model: "haiku",
    language: "en",
    prompt,
    source,
    sourceMeta,
    task,
    tool: "herdr",
  });
  assert.equal(job.dir, jobDir(runtime, repo, diff.sk));
  assert.equal(job.done, false);
  assert.equal(job.code, null);
  assert.equal(job.meta.sourceMeta.kind, "uncommitted");
  assert.deepEqual(job.meta.sourceMeta, sourceMeta);
  assert.deepEqual(job.meta.generator, {
    tool: "herdr",
    version: "0.11.0",
    backend: "claude",
    model: "haiku",
    language: "en",
    promptVersion: PROMPT_VERSION,
  });
  assert.equal(job.meta.source.kind, "uncommitted");
  assert.equal(job.meta.sk, "uncommitted");
  assert.equal(job.meta.top, "/synthetic/repo");
  assert.equal(job.meta.key, key);
  assert.equal(typeof job.meta.started, "number");
  assert.ok(job.meta.deadline > job.meta.started);
  assert.equal(job.meta.auto, false);
  assert.deepEqual(job.meta.before, []);
  assert.equal(job.meta.hunkCount, 1);
  assert.deepEqual(job.meta.task, {
    from: task.from,
    label: task.label,
    short: task.short,
    text: task.text,
    context: task.context,
    key: taskKey(task),
  });
  assert.deepEqual(job.meta.digestFiles, diff.digestFiles);
  assert.deepEqual(job.meta.idByAlias, diff.idByAlias);
  // Everything the runner needs is in the job folder before launch.
  const metaOnDisk = await readJson(runtime, `${job.dir}/meta.json`);
  assert.equal(metaOnDisk.task.text, "secret task text");
  assert.equal(metaOnDisk.task.context, "secret context");
  const diffOnDisk = await readJson(runtime, `${job.dir}/diff.json`);
  assert.equal(diffOnDisk.files[0].path, "a.txt");
  assert.equal(diffOnDisk.files[0].hunks[0].lines[0].text, "one");
  for (const file of ["system.txt", "prompt.txt", "schema.json", "run.sh"]) {
    assert.equal(typeof await runtime.readFile(`${job.dir}/${file}`), "string", `${file} written`);
  }
  assert.equal(await runtime.readFile(`${job.dir}/system.txt`), prompt.system);
  assert.equal(await runtime.readFile(`${job.dir}/prompt.txt`), prompt.prompt);

  let ready = null;
  for (let i = 0; i < 250 && !ready; i++) {
    const found = await jobOf(runtime, repo, diff.sk);
    if (found?.done) ready = await finished(runtime, found);
    else if (!found) {
      // no job read yet
    }
    if (!ready) await runtime.sleep(20);
  }
  assert.ok(ready, "job finished within 5s");
  assert.equal(ready.done, true);
  assert.equal(ready.code.trim(), "0");

  const doc = await finishJob(runtime, ready);
  assert.equal(doc.format, "walkthrough/v1");
  assert.equal(doc.id, key);
  assert.deepEqual(doc.generator, {
    tool: "herdr",
    version: "0.11.0",
    backend: "claude",
    model: "haiku",
    language: "en",
    promptVersion: 3,
  });
  assert.equal(doc.cost, 0.002);
  assert.equal(doc.diff.files[0].hunks[0].lines[0].text, "one");
  assert.equal(doc.walkthrough.parts[0].steps[0].text, "a changed from one to two.");
  assert.ok(await readDocument(runtime, key));
  assert.deepEqual(await readPointer(runtime, placeKey(repo.top, diff.sk)), { key, top: repo.top, source: diff.sk });
  assert.equal(await finishJob(runtime, ready), null);
  assert.deepEqual(doc.task, {
    from: "own",
    label: "Your own words",
    short: "yours",
    key: taskKey(task),
  });
  assert.equal(JSON.stringify(doc).includes("secret task text"), false);
  assert.equal(JSON.stringify(doc).includes("secret context"), false);
  assert.equal(JSON.stringify(doc.source).includes("/synthetic/repo"), false);
  assert.equal(JSON.stringify(doc.source).includes(home), false);
  assert.equal(await runtime.stat(job.dir), null, "finish removes the claimed job folder");
});

test("eviction and claimed folder cleanup failures do not fail a committed job", async (t) => {
  const { runtime, cleanup } = await tempWithClaude();
  t.after(cleanup);
  const { diff, repo, source, sourceMeta } = sample();
  const key = keyFor(repo, diff, "haiku", "en");
  const prompt = preparePrompt(diff, { language: "en", previous: null });
  await startJob(runtime, repo, diff, { key, model: "haiku", language: "en", prompt, source, sourceMeta, tool: "herdr" });
  let ready = null;
  for (let i = 0; i < 250 && !ready; i++) {
    const found = await jobOf(runtime, repo, diff.sk);
    if (found?.done) ready = await finished(runtime, found);
    if (!ready) await runtime.sleep(20);
  }
  assert.ok(ready, "job finished within 5s");

  const stubborn = { ...runtime, readdir: async (path) => {
    if (path === paths(runtime).entries) throw new Error("eviction failed");
    return runtime.readdir(path);
  }, remove: async (path) => {
    if (path.includes(".taken-")) throw new Error("EBUSY: claimed folder is busy");
    return await runtime.remove(path);
  } };
  const doc = await finishJob(stubborn, ready);
  assert.equal(doc.id, key);
  assert.ok(await readDocument(runtime, key), "the document is stored");
  assert.deepEqual(await readPointer(runtime, placeKey(repo.top, diff.sk)), { key, top: repo.top, source: diff.sk });
  assert.deepEqual(await runtime.readdir(paths(runtime).failed), [], "nothing is moved to failed");
});

test("a commit subject with path-like tokens generates and stores its document", async (t) => {
  const { runtime, cleanup } = await tempWithClaude();
  t.after(cleanup);
  const { diff, repo } = sample();
  const source = { kind: "commit", hash: "abc123def456", subject: "Add /health endpoint, fix redirect to /login" };
  const sk = "commit:abc123def456";
  const sourceMeta = sourceMetaOf(repo, source, { sk, what: describe(source, repo) });
  const commitDiff = { ...diff, sk };
  const key = keyFor(repo, commitDiff, "haiku", "en");
  const prompt = preparePrompt(commitDiff, { language: "en", previous: null });
  await startJob(runtime, repo, commitDiff, { key, model: "haiku", language: "en", prompt, source, sourceMeta, tool: "herdr" });
  let ready = null;
  for (let i = 0; i < 250 && !ready; i++) {
    const found = await jobOf(runtime, repo, sk);
    if (found?.done) ready = await finished(runtime, found);
    if (!ready) await runtime.sleep(20);
  }
  assert.ok(ready, "job finished within 5s");
  const doc = await finishJob(runtime, ready);
  assert.match(doc.source.label, /Add \/health endpoint, fix redirect to \/login/);
  assert.ok(await readDocument(runtime, key), "the document is stored");
});

test("startJob uses one slot per source, replacing the previous job and keeping other sources separate", async (t) => {
  const { runtime, cleanup } = await tempWithClaude({ slow: true });
  t.after(cleanup);
  const { diff, repo, source, sourceMeta } = sample();
  const prompt = preparePrompt(diff, { language: "en", previous: null });
  const first = await startJob(runtime, repo, diff, {
    key: "key-one",
    model: "haiku",
    language: "en",
    prompt,
    source,
    sourceMeta,
    tool: "herdr",
  });
  const second = await startJob(runtime, repo, diff, {
    key: "key-two",
    model: "haiku",
    language: "en",
    prompt,
    source,
    sourceMeta,
    tool: "herdr",
  });
  assert.equal(second.dir, first.dir, "same place reuses its slot directory");
  const found = await jobOf(runtime, repo, diff.sk);
  assert.equal(found.meta.key, "key-two", "the newer job owns the slot");
  assert.equal(await alive(runtime, second), true);

  const stagedDiff = { ...diff, sk: "staged", what: "Staged changes." };
  const stagedMeta = { ...sourceMeta, key: "staged", label: "Staged changes." };
  const staged = await startJob(runtime, repo, stagedDiff, {
    key: "key-staged",
    model: "haiku",
    language: "en",
    prompt,
    source: { kind: "staged" },
    sourceMeta: stagedMeta,
    tool: "herdr",
  });
  assert.notEqual(staged.dir, first.dir);
  assert.equal(staged.dir, jobDir(runtime, repo, "staged"));
  assert.ok(await runtime.stat(staged.dir));

  await cancelJob(runtime, staged);
  assert.equal(await runtime.stat(staged.dir), null);
  await cancelJob(runtime, second);
  assert.equal(await runtime.stat(second.dir), null);
});

test("keepFailedJob moves the claimed folder under failed and returns its path there", async (t) => {
  const { runtime, cleanup } = await tempWithClaude();
  t.after(cleanup);
  const claimed = `${paths(runtime).jobs}/kept-claimed.taken-abc`;
  await runtime.writeFile(`${claimed}/out.json`, "{}");
  const kept = await keepFailedJob(runtime, "place-name", claimed);
  assert.ok(kept);
  assert.ok(kept.startsWith(paths(runtime).failed));
  assert.equal(await runtime.stat(claimed), null);
  assert.equal(await runtime.readFile(`${kept}/out.json`), "{}");
  assert.ok(await runtime.stat(kept));
  // A missing claimed folder cannot be moved; it returns null and leaves nothing behind.
  assert.equal(await keepFailedJob(runtime, "place-name", claimed), null);
});

test("a failed finish keeps the job under failed and appends that path to the error", async (t) => {
  const { runtime, cleanup } = await tempWithClaude();
  t.after(cleanup);
  const { diff, repo, sourceMeta } = sample();
  const dir = `${paths(runtime).jobs}/failed-slot`;
  const meta = {
    key: "failed-key",
    backend: "claude",
    model: "haiku",
    language: "en",
    top: repo.top,
    sk: diff.sk,
    sourceMeta,
    idByAlias: diff.idByAlias,
    digestFiles: diff.digestFiles,
    before: [],
    task: null,
    generator: { tool: "herdr", version: "0.11.0", backend: "claude", model: "haiku", language: "en", promptVersion: PROMPT_VERSION },
  };
  await runtime.writeFile(`${dir}/meta.json`, JSON.stringify(meta));
  await runtime.writeFile(`${dir}/diff.json`, JSON.stringify(diff));
  await runtime.writeFile(`${dir}/out.json`, "");
  await runtime.writeFile(`${dir}/err.txt`, "claude failed badly\n");
  await runtime.writeFile(`${dir}/code`, "1\n");
  await assert.rejects(
    finishJob(runtime, { dir, meta, done: true, code: "1\n" }),
    (error) => {
      assert.match(error.message, /claude failed badly/);
      assert.ok(error.message.includes(paths(runtime).failed));
      return true;
    },
  );
  assert.equal(await runtime.stat(dir), null);
  const failed = await runtime.readdir(paths(runtime).failed);
  assert.ok(failed.some((name) => name.startsWith("failed-slot-")));
});
