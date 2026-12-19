// The Herdr adapter's Runtime: file, process, env and notification effects over
// Node fs/child_process fake Herdr bindings in a temp home.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildHerdrRuntime } from "../mods/walkthrough/runtime.js";

const nodeExec = (command, args = [], options = {}) => new Promise((resolve) => {
  execFile(
    command,
    args,
    { cwd: options.cwd, env: options.env ?? process.env, maxBuffer: 1 << 26 },
    (error, stdout, stderr) => resolve({
      code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
      stdout: stdout ?? "",
      stderr: stderr ?? "",
    }),
  );
});

function fakeBindings(root, overrides = {}) {
  const notified = [];
  const calls = [];
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const bindings = {
    exec: (command, args = [], options = {}) => {
      calls.push({ command, args, options });
      // If a caller supplies env, use it as-is against the child process so a
      // missing PATH cannot be masked by the test harness.
      return nodeExec(command, args, options.env ? { cwd: options.cwd, env: options.env } : { cwd: options.cwd });
    },
    home: () => home,
    appHome: () => join(root, "app"),
    readTextFile: async (path) => {
      try { return readFileSync(path, "utf8"); } catch { return null; }
    },
    writeTextFile: async (path, text, expected) => {
      let current = null;
      try { current = readFileSync(path, "utf8"); } catch { /* missing */ }
      if (current !== expected) throw new Error("stale write");
      writeFileSync(path, text);
      return null;
    },
    notify: (note) => { notified.push(note); },
    ...overrides,
  };
  return { bindings, home, root, notified, calls };
}

test("buildHerdrRuntime implements the Runtime file and directory contract", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "walkthrough-runtime-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { bindings, home } = fakeBindings(root);
  const runtime = buildHerdrRuntime(bindings);
  await runtime.writeFile(`${home}/nested/a.txt`, "one");
  assert.equal(await runtime.readFile(`${home}/nested/a.txt`), "one");
  await runtime.writeFile(`${home}/nested/a.txt`, "two");
  assert.equal(await runtime.readFile(`${home}/nested/a.txt`), "two");
  assert.deepEqual(readdirSync(`${home}/nested`), ["a.txt"], "atomic write leaves no temp file");
  assert.equal(await runtime.readFile(`${home}/missing.txt`), null);

  assert.equal(await runtime.mkdir(`${home}/lock`), true);
  assert.equal(await runtime.mkdir(`${home}/lock`), false);
  const st = await runtime.stat(`${home}/lock`);
  assert.equal(st.isDirectory, true);
  assert.ok(st.mtimeMs > 0);
  assert.equal(Number.isFinite(st.size), true);
  const fileStat = await runtime.stat(`${home}/nested/a.txt`);
  assert.equal(fileStat.isDirectory, false);
  assert.equal(fileStat.size, 3);

  await runtime.copyFile(`${home}/nested/a.txt`, `${home}/nested/b.txt`);
  assert.equal(await runtime.readFile(`${home}/nested/b.txt`), "two");
  await runtime.rename(`${home}/nested/b.txt`, `${home}/nested/c.txt`);
  assert.equal(await runtime.readFile(`${home}/nested/b.txt`), null);
  assert.equal(await runtime.readFile(`${home}/nested/c.txt`), "two");
  await runtime.mkdirp(`${home}/deep/a/b`);
  assert.deepEqual(await runtime.readdir(`${home}/deep/a/b`), []);
  await runtime.touch(`${home}/nested/c.txt`);
  assert.ok(existsSync(`${home}/nested/c.txt`));

  // A failed atomic write keeps the old content and leaves no temp file.
  const failing = buildHerdrRuntime({
    ...bindings,
    writeTextFile: async () => { throw new Error("disk full"); },
  });
  await assert.rejects(failing.writeFile(`${home}/nested/a.txt`, "three"), /disk full/);
  assert.equal(await runtime.readFile(`${home}/nested/a.txt`), "two");
  assert.deepEqual(readdirSync(`${home}/nested`).sort(), ["a.txt", "c.txt"]);

  await runtime.remove(`${home}/nested`);
  assert.equal(await runtime.readdir(`${home}/nested`), null);
  assert.equal(await runtime.stat(`${home}/nested`), null);
  assert.equal(await runtime.readFile(`${home}/nested/a.txt`), null);
});

test("stat uses the BSD epoch-seconds format (%m) when GNU stat is unavailable", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "walkthrough-runtime-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  const home = join(root, "home");
  const lock = join(home, "lock");
  mkdirSync(bin, { recursive: true });
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(bin, "stat"), `#!/bin/sh
case "$1" in
  -c) echo "stat: illegal option -- c" >&2; exit 1 ;;
  -f)
    case "$2" in
      '%m|%z') printf '1700000000|42\\n'; exit 0 ;;
      *) echo "bad format: $2" >&2; exit 1 ;;
    esac ;;
  *) exit 1 ;;
esac
`);
  chmodSync(join(bin, "stat"), 0o755);
  const bindings = {
    exec: (command, args = [], options = {}) => nodeExec(command, args, {
      cwd: options.cwd,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...(options.env ?? {}) },
    }),
    home: () => home,
    appHome: () => join(root, "app"),
    readTextFile: async () => null,
    writeTextFile: async () => null,
    notify: () => {},
  };
  const runtime = buildHerdrRuntime(bindings);
  const st = await runtime.stat(lock);
  assert.deepEqual(st, { mtimeMs: 1700000000 * 1000, size: 42, isDirectory: true });
});

test("exec merges explicit env over inherited PATH, normalizes rejections, and notify forwards", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "walkthrough-runtime-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const envName = "WALKTHROUGH_ADAPTER_TEST_ENV";
  const previous = process.env[envName];
  process.env[envName] = "inherited";
  t.after(() => {
    if (previous === undefined) delete process.env[envName];
    else process.env[envName] = previous;
  });
  const { bindings, home, notified } = fakeBindings(root);
  const clock = { at: 123456 };
  const runtime = buildHerdrRuntime(bindings, { now: () => clock.at });
  assert.equal(runtime.home(), home);
  assert.equal(runtime.appHome(), join(root, "app"));
  assert.equal(runtime.env(envName), "inherited");
  assert.equal(runtime.now(), clock.at);

  const ok = await runtime.exec(
    "sh",
    ["-c", 'printf "%s\\n%s\\n%s" "$HOME" "$PATH" "$PROBE"'],
    { cwd: home, env: { HOME: `${home}/override`, PROBE: "yes" } },
  );
  assert.equal(ok.code, 0);
  const [outHome, outPath, outProbe] = ok.stdout.split("\n");
  assert.equal(outHome, `${home}/override`);
  assert.ok(outPath.length > 0, "PATH is preserved when env overrides are supplied");
  assert.equal(outProbe, "yes");

  const note = { title: "Walkthrough", body: "Hello", level: "warning" };
  runtime.notify(note);
  assert.deepEqual(notified, [note]);

  const rejected = buildHerdrRuntime({
    ...bindings,
    exec: async () => {
      const error = new Error("spawn missing ENOENT");
      error.code = "ENOENT";
      throw error;
    },
  });
  assert.deepEqual(await rejected.exec("missing"), { code: 127, stdout: "", stderr: "spawn missing ENOENT" });

  const nonzero = buildHerdrRuntime({ ...bindings, exec: async () => ({ code: 2, stdout: "out", stderr: "err" }) });
  assert.deepEqual(await nonzero.exec("x"), { code: 2, stdout: "out", stderr: "err" });

  // readFile falls back to readTextFile when cat cannot run or fails.
  const fallbackCalls = [];
  const fallback = buildHerdrRuntime({
    ...bindings,
    exec: async (command, args) => {
      fallbackCalls.push([command, ...(args ?? [])]);
      return { code: 1, stdout: "", stderr: "cat unavailable" };
    },
    readTextFile: async () => "fallback text",
  });
  assert.equal(await fallback.readFile("/synthetic/file"), "fallback text");
  assert.equal(fallbackCalls[0][0], "cat");
});

test("mkdir surfaces permission failures immediately", async () => {
  const runtime = buildHerdrRuntime({ exec: async () => ({ code: 1, stderr: "Permission denied" }) });
  await assert.rejects(runtime.mkdir("/locked"), /Permission denied/);
});
