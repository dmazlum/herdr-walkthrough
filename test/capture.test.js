import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, utimesSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildDigest } from "../packages/core/src/digest.js";
import { turnSource, parseMeta } from "../packages/core/src/turns.js";
import { loadSections } from "../packages/core/src/sources.js";
import { longHash } from "../packages/core/src/hash.js";
import { paths } from "../packages/core/src/runtime.js";
import {
  turnsRoot,
  turnsFolder,
  startTurn,
  endTurn,
  claimRecorder,
  listTurns,
  closeTurn,
} from "../packages/core/src/capture.js";
import { makeTempRuntime } from "./helpers/temp-runtime.js";

async function git(runtime, cwd, ...args) {
  const r = await runtime.exec("git", args, { cwd });
  if (r.code !== 0) throw new Error(r.stderr || `git ${args[0]} failed`);
  return r.stdout.trim();
}

async function makeRepo(t, runtime) {
  const top = await realpath(await mkdtemp(join(tmpdir(), "walkthrough-turn-")));
  t.after(() => rm(top, { recursive: true, force: true }));
  await git(runtime, top, "init", "-q", "-b", "main");
  await git(runtime, top, "config", "user.email", "t@t");
  await git(runtime, top, "config", "user.name", "t");
  await git(runtime, top, "config", "maintenance.auto", "false");
  await git(runtime, top, "config", "gc.auto", "0");
  await writeFile(join(top, "a.txt"), "one\ntwo\n");
  await writeFile(join(top, "keep.txt"), "kept\n");
  await git(runtime, top, "add", "-A");
  await git(runtime, top, "commit", "-qm", "first");
  return top;
}

/** Every file under .git/objects with its size and time, and the index's bytes: a snapshot must not touch them. */
function gitState(repo) {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else files.push(`${path}:${statSync(path).size}:${statSync(path).mtimeMs}`);
    }
  };
  walk(join(repo, ".git/objects"));
  return { objects: files.sort(), index: readFileSync(join(repo, ".git/index")).toString("base64") };
}

test("a recorded turn snapshots before and after, lists as a turn, and reads only the turn's changes", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  const top = await makeRepo(t, runtime);

  // Work from before the turn is not the turn's.
  await writeFile(join(top, "keep.txt"), "edited before the turn\n");
  await writeFile(join(top, "early.txt"), "new before the turn\n");
  const before = gitState(top);

  const root = turnsRoot(runtime);
  assert.equal(root, paths(runtime).turns);
  const folder = await turnsFolder(runtime, top);
  assert.ok(folder);
  assert.ok(folder.startsWith(`${root}/`));
  assert.ok((await runtime.stat(folder))?.isDirectory);

  const turn = await startTurn(runtime, folder, top, { prompt: "Make two TWO", session: "s1", started: 1000 });
  assert.ok(turn);
  assert.match(turn.id, /^1-\d+$/);
  assert.equal(turn.started, 1000);
  assert.equal(turn.session, "s1");
  const startJson = JSON.parse(await runtime.readFile(`${turn.dir}/start.json`));
  assert.equal(startJson.prompt, "Make two TWO");
  assert.equal(startJson.session_id, "s1");
  assert.equal(startJson.cwd, top);
  assert.equal(startJson.hook_event_name, "UserPromptSubmit");
  const startMeta = parseMeta(await runtime.readFile(`${turn.dir}/start.meta`));
  assert.match(startMeta.tree, /^[0-9a-f]{40,64}$/);
  assert.equal(startMeta.started, "1");
  assert.equal(startMeta.session, "s1");
  assert.equal(startMeta.recorder, "1");

  await writeFile(join(top, "a.txt"), "one\nTWO\n");
  await writeFile(join(top, "added.txt"), "added in the turn\n");
  await endTurn(runtime, top, turn);

  const endMeta = parseMeta(await runtime.readFile(`${turn.dir}/end.meta`));
  assert.match(endMeta.tree, /^[0-9a-f]{40,64}$/);
  assert.match(endMeta.ended, /^\d+$/);
  assert.equal(endMeta.interrupted, undefined);

  const turns = await listTurns(runtime, folder);
  assert.equal(turns.length, 1);
  assert.equal(turns[0].id, turn.id);
  assert.equal(turns[0].prompt, "Make two TWO");
  assert.equal(turns[0].session, "s1");
  assert.equal(turns[0].recorded, true);
  assert.equal(turns[0].state, "done");
  assert.ok(turns[0].endTree);

  const { sections, unread } = await loadSections(runtime.exec, top, turnSource(turns[0]));
  const files = buildDigest(sections).files;
  assert.deepEqual(unread, []);
  assert.ok(files.length > 0);
  assert.ok(files.every((file) => file.scope === "turn"));
  assert.deepEqual(
    files.map((file) => `${file.scope}:${file.path}:${file.status}`).sort(),
    ["turn:a.txt:modified", "turn:added.txt:added"],
  );

  assert.deepEqual(gitState(top), before, "turn snapshots leave .git/index and .git/objects untouched");
});

test("claimRecorder leases a repository to one owner and lets another take over after a stale minute", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  const top = await makeRepo(t, runtime);
  const folder = await turnsFolder(runtime, top);

  assert.equal(await claimRecorder(runtime, folder, "a"), true);
  assert.equal(await claimRecorder(runtime, folder, "b"), false);
  const ownerPath = `${paths(runtime).recorders}/${longHash(folder)}/owner`;
  assert.equal(await runtime.readFile(ownerPath), "a");
  // A same-owner claim renews.
  assert.equal(await claimRecorder(runtime, folder, "a"), true);

  const old = new Date(Date.now() - 120_000);
  utimesSync(ownerPath, old, old);
  assert.equal(await claimRecorder(runtime, folder, "b"), true);
  assert.equal(await runtime.readFile(ownerPath), "b");
});

test("closeTurn freezes a turn with interrupted=1 end metadata", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  const top = await makeRepo(t, runtime);
  const folder = await turnsFolder(runtime, top);
  const turn = await startTurn(runtime, folder, top, { prompt: "Work", session: "s2", started: Date.now() });
  await writeFile(join(top, "a.txt"), "one\nTWO\n");
  await closeTurn(runtime, top, turn);

  const endMeta = parseMeta(await runtime.readFile(`${turn.dir}/end.meta`));
  assert.match(endMeta.tree, /^[0-9a-f]{40,64}$/);
  assert.equal(endMeta.interrupted, "1");
  const turns = await listTurns(runtime, folder);
  const frozen = turns.find((item) => item.id === turn.id);
  assert.ok(frozen);
  assert.equal(frozen.frozen, true);
  assert.equal(frozen.state, "interrupted");
});

test("concurrent stale lease contenders elect one owner using the injected clock", async (t) => {
  const { runtime, clock, cleanup } = await makeTempRuntime({ now: 1700000000000 });
  t.after(cleanup);
  assert.equal(await claimRecorder(runtime, "/repo", "old"), true);
  clock.advance(60_001);
  const won = await Promise.all(["a", "b", "c"].map(owner => claimRecorder(runtime, "/repo", owner)));
  assert.equal(won.filter(Boolean).length, 1);
});

test("a turn collision preserves the existing folder and listing stops at a UTF-8 boundary", async (t) => {
  const { runtime, cleanup } = await makeTempRuntime();
  t.after(cleanup);
  const top = await makeRepo(t, runtime);
  const folder = await turnsFolder(runtime, top);
  const mkdir = runtime.mkdir;
  let occupied;
  runtime.mkdir = async (dir) => {
    if (!occupied) {
      occupied = dir;
      await runtime.writeFile(`${dir}/start.json`, "original");
      return false;
    }
    return mkdir(dir);
  };
  const turn = await startTurn(runtime, folder, top, { prompt: "🌍".repeat(20000) });
  assert.notEqual(turn.dir, occupied);
  assert.equal(await runtime.readFile(`${occupied}/start.json`), "original");
  const [listed] = await listTurns(runtime, folder);
  assert.equal(listed.prompt, "🌍".repeat(Math.floor((65536 - '{"prompt":"'.length) / 4)));
});
