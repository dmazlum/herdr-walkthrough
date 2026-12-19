// A Node implementation of the Runtime contract over a temporary home
// directory. Tests inject this instead of touching the real home directory.
import { spawn } from "node:child_process";
import {
  copyFile as fsCopyFile,
  mkdir as fsMkdir,
  mkdtemp,
  readFile as fsReadFile,
  readdir as fsReaddir,
  rename as fsRename,
  rm as fsRm,
  stat as fsStat,
  utimes,
  writeFile as fsWriteFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

let tempCounter = 0;

export async function makeTempRuntime({ now, env = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), "walkthrough-test-"));
  const home = join(root, "home");
  const bin = join(root, "bin");
  await fsMkdir(home, { recursive: true });
  await fsMkdir(bin, { recursive: true });
  const dirs = { root, home, bin };

  const base = typeof now === "number" ? () => now : typeof now === "function" ? now : () => Date.now();
  let shift = 0;
  const clock = {
    now: () => base() + shift,
    advance(ms) {
      shift += ms;
      return clock.now();
    },
  };

  const notifications = [];
  const runtime = {
    notifications,
    async exec(program, args = [], opts = {}) {
      return await new Promise((resolve) => {
        let settled = false;
        const done = (result) => {
          if (settled) return;
          settled = true;
          resolve(result);
        };
        let child;
        try {
          child = spawn(program, args, {
            cwd: opts.cwd,
            env: { ...process.env, ...env, ...(opts.env ?? {}) },
            stdio: ["ignore", "pipe", "pipe"],
          });
        } catch (error) {
          done({ code: 127, stdout: "", stderr: error?.message ?? String(error) });
          return;
        }
        let stdout = "";
        let stderr = "";
        child.stdout?.on("data", (chunk) => { stdout += chunk; });
        child.stderr?.on("data", (chunk) => { stderr += chunk; });
        child.on("error", (error) => done({ code: 127, stdout: "", stderr: error?.message ?? String(error) }));
        child.on("close", (code, signal) => done({ code: code ?? (signal ? 1 : 0), stdout, stderr }));
      });
    },
    async readFile(path) {
      try {
        return await fsReadFile(path, "utf8");
      } catch {
        return null;
      }
    },
    async writeFile(path, text) {
      await fsMkdir(dirname(path), { recursive: true });
      const tmp = `${path}.tmp-${process.pid}-${++tempCounter}-${Math.random().toString(36).slice(2, 8)}`;
      try {
        await fsWriteFile(tmp, String(text));
        if (now !== undefined) {
          const at = clock.now() / 1000;
          await utimes(tmp, at, at);
        }
        await fsRename(tmp, path);
      } catch (error) {
        await fsRm(tmp, { force: true }).catch(() => {});
        throw error;
      }
    },
    async copyFile(from, to) {
      await fsMkdir(dirname(to), { recursive: true });
      await fsCopyFile(from, to);
    },
    async mkdir(path) {
      try {
        await fsMkdir(path);
      } catch (error) {
        if (error?.code === "EEXIST") return false;
        throw error;
      }
      const at = clock.now() / 1000;
      await utimes(path, at, at);
      return true;
    },
    async mkdirp(path) {
      await fsMkdir(path, { recursive: true });
      const at = clock.now() / 1000;
      await utimes(path, at, at);
    },
    async remove(path) {
      await fsRm(path, { recursive: true, force: true });
    },
    async rename(from, to) {
      await fsRename(from, to);
    },
    async readdir(path) {
      try {
        return (await fsReaddir(path)).sort();
      } catch {
        return null;
      }
    },
    async stat(path) {
      try {
        const st = await fsStat(path);
        return { mtimeMs: st.mtimeMs, size: st.size, isDirectory: st.isDirectory() };
      } catch {
        return null;
      }
    },
    async touch(path) {
      const st = await fsStat(path).catch(() => null);
      if (!st) return;
      const at = (now === undefined ? Math.max(clock.now(), st.mtimeMs + 1) : clock.now()) / 1000;
      await utimes(path, at, at);
    },
    home: () => home,
    env(name) {
      if (Object.hasOwn(env, name)) return env[name];
      return process.env[name];
    },
    now: () => clock.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    notify: (note) => { notifications.push(note); },
  };

  const cleanup = async () => { await fsRm(root, { recursive: true, force: true }); };
  return { runtime, home, dirs, clock, cleanup };
}
