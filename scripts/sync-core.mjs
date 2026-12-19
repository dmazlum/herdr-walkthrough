// Vendors packages/core/src into the Herdr mod. The copy is generated, never
// edited by hand: `--check` fails when the two differ so CI catches drift.
import { mkdir, readdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = join(root, "packages/core/src");
const target = join(root, "mods/walkthrough/vendor/core");

async function listFiles(dir, base = dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(path, base));
    else if (entry.isFile()) files.push(relative(base, path));
  }
  return files;
}

async function readIfExists(path) {
  try {
    return await readFile(path);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function pruneEmptyDirs(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const path = join(dir, entry.name);
    await pruneEmptyDirs(path);
    if ((await readdir(path)).length === 0) await rmdir(path);
  }
}

async function main(check) {
  const sourceFiles = await listFiles(source);
  const targetFiles = await listFiles(target);
  const sourceSet = new Set(sourceFiles);

  if (check) {
    const drift = [];
    for (const file of sourceFiles) {
      const expected = await readFile(join(source, file));
      const actual = await readIfExists(join(target, file));
      if (actual === null || !expected.equals(actual)) drift.push(`mods/walkthrough/vendor/core/${file}`);
    }
    for (const file of targetFiles) {
      if (!sourceSet.has(file)) drift.push(`mods/walkthrough/vendor/core/${file}`);
    }
    for (const path of drift) console.log(path);
    return drift.length ? 1 : 0;
  }

  for (const file of sourceFiles) {
    const bytes = await readFile(join(source, file));
    const existing = await readIfExists(join(target, file));
    if (existing !== null && existing.equals(bytes)) continue;
    const path = join(target, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }
  for (const file of targetFiles) {
    if (!sourceSet.has(file)) await rm(join(target, file));
  }
  await pruneEmptyDirs(target);
  return 0;
}

process.exitCode = await main(process.argv.slice(2).includes("--check"));
