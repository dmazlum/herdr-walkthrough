import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// Core is platform-independent: every host effect goes through an injected
// Runtime, never a direct import of node, Herdr, gpui or mod-local modules.
const root = fileURLToPath(new URL("../", import.meta.url));
const src = join(root, "packages/core/src");
const forbidden = /from\s+["'](node:|herdr|gpui-base|gpui-kit|\.\.\/mods|\/)/;

function filesIn(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? filesIn(path) : [path];
  });
}

test("packages/core/src imports no node, Herdr, gpui or mod-local modules", () => {
  assert.ok(existsSync(src), "packages/core/src exists");
  const files = filesIn(src);
  assert.ok(files.length > 0, "packages/core/src has files");
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    assert.doesNotMatch(source, forbidden, `${file} imports a forbidden module`);
  }
});

test("mods/walkthrough/vendor/core matches packages/core/src byte-for-byte", () => {
  const result = spawnSync(process.execPath, [join(root, "scripts/sync-core.mjs"), "--check"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `sync --check failed:\n${result.stdout}${result.stderr}`);
});
