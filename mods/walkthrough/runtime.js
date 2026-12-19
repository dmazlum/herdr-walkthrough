// The Herdr side of the core Runtime contract: every file, process, clock and
// notification effect the shared core asks for, over Herdr's native bindings.
// Core modules stay platform-independent; only this thin adapter touches the
// host.

const parentOf = (path) => {
  const text = String(path);
  const cut = Math.max(text.lastIndexOf("/"), text.lastIndexOf("\\"));
  if (cut < 0) return ".";
  if (cut === 0) return text.slice(0, 1);
  return text.slice(0, cut);
};

const messageOf = (error) => {
  if (typeof error?.message === "string" && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return "exec failed";
};

const STAT = `if out=$(stat -c '%.9Y|%s' "$1" 2>/dev/null); then :; else out=$(stat -f '%.9Fm|%z' "$1" 2>/dev/null || stat -f '%m|%z' "$1" 2>/dev/null) || exit 1; fi
if [ -d "$1" ]; then kind=1; else kind=0; fi
printf '%s|%s\\n' "$out" "$kind"`;

let writeSequence = 0;

/**
 * Build the shared Runtime over Herdr's bindings.
 * @param {{ exec: Function, home: Function, appHome?: Function, readTextFile: Function, writeTextFile: Function, notify?: Function, sleep?: Function }} bindings
 * @param {{ now?: () => number }} [options]
 */
export function buildHerdrRuntime(bindings, { now = Date.now } = {}) {
  const clock = typeof now === "function" ? now : () => now;
  const sleep = typeof bindings.sleep === "function"
    ? (ms) => bindings.sleep(ms)
    : (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const runtime = {
    async exec(program, args = [], opts = {}) {
      const options = {};
      if (opts.cwd !== undefined) options.cwd = opts.cwd;
      if (opts.env !== undefined) {
        // Herdr's exec inherits the user's environment; explicit overrides are
        // laid over that inherited set so PATH and the rest stay available.
        options.env = { ...(globalThis.process?.env ?? {}), ...opts.env };
      }
      try {
        const result = await bindings.exec(program, args, options);
        return {
          code: typeof result?.code === "number" ? result.code : (result ? 0 : 1),
          stdout: typeof result?.stdout === "string" ? result.stdout : "",
          stderr: typeof result?.stderr === "string" ? result.stderr : "",
        };
      } catch (error) {
        const rawCode = error?.code ?? error?.status;
        return {
          code: typeof rawCode === "number" && Number.isFinite(rawCode) ? rawCode : 127,
          stdout: typeof error?.stdout === "string" ? error.stdout : "",
          stderr: typeof error?.stderr === "string" && error.stderr ? error.stderr : messageOf(error),
        };
      }
    },

    async readFile(path) {
      const result = await runtime.exec("cat", [path]);
      if (result.code === 0) return result.stdout;
      try {
        const text = await bindings.readTextFile(path);
        return text === undefined ? null : text;
      } catch {
        return null;
      }
    },

    async writeFile(path, text) {
      const parent = parentOf(path);
      if (parent && parent !== ".") await runtime.mkdirp(parent);
      writeSequence += 1;
      const temp = `${path}.tmp-${Math.floor(clock()).toString(36)}-${writeSequence.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      try {
        await bindings.writeTextFile(temp, String(text), null);
        const moved = await runtime.exec("mv", ["-f", temp, path]);
        if (moved.code !== 0) {
          throw new Error((moved.stderr || moved.stdout || `mv exited with ${moved.code}`).trim());
        }
      } catch (error) {
        await runtime.remove(temp).catch(() => undefined);
        throw error;
      }
    },

    async copyFile(from, to) {
      const result = await runtime.exec("cp", ["-p", from, to]);
      if (result.code !== 0) throw new Error((result.stderr || result.stdout || `cp exited with ${result.code}`).trim());
    },

    async mkdir(path) {
      const result = await runtime.exec("mkdir", [path], { env: { LC_ALL: "C" } });
      if (result.code === 0) return true;
      // A competing owner can release the lock before a follow-up stat.
      if (/File exists/.test(result.stderr) || (await runtime.stat(path))?.isDirectory) return false;
      throw new Error((result.stderr || result.stdout || `mkdir exited with ${result.code}`).trim());
    },

    async mkdirp(path) {
      const result = await runtime.exec("mkdir", ["-p", path]);
      if (result.code !== 0) throw new Error((result.stderr || result.stdout || `mkdir -p exited with ${result.code}`).trim());
    },

    async remove(path) {
      const result = await runtime.exec("rm", ["-rf", path]);
      if (result.code !== 0) throw new Error((result.stderr || result.stdout || `rm exited with ${result.code}`).trim());
    },

    async rename(from, to) {
      const result = await runtime.exec("mv", ["-f", from, to]);
      if (result.code !== 0) throw new Error((result.stderr || result.stdout || `mv exited with ${result.code}`).trim());
    },

    async readdir(path) {
      const result = await runtime.exec("ls", ["-1A", path]);
      if (result.code !== 0) return null;
      return (result.stdout ?? "").split("\n").filter((name) => name !== "").sort();
    },

    async stat(path) {
      const result = await runtime.exec("sh", ["-c", STAT, "stat", path]);
      if (result.code !== 0) return null;
      const [mtime, size, directory] = (result.stdout ?? "").trim().split("|");
      const mtimeSeconds = Number.parseFloat(mtime);
      const bytes = Number(size);
      if (!Number.isFinite(mtimeSeconds) || !Number.isFinite(bytes)) return null;
      return {
        mtimeMs: mtimeSeconds * 1000,
        size: bytes,
        isDirectory: directory === "1",
      };
    },

    async touch(path) {
      const result = await runtime.exec("touch", ["-c", path]);
      if (result.code !== 0) throw new Error((result.stderr || result.stdout || `touch exited with ${result.code}`).trim());
    },

    home: () => bindings.home(),
    appHome: () => (typeof bindings.appHome === "function" ? bindings.appHome() : ""),
    env: (name) => globalThis.process?.env?.[name],
    now: () => clock(),
    sleep,
    notify: (note) => bindings.notify?.(note),
  };

  return runtime;
}
