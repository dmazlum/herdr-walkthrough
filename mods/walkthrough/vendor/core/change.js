// Reading a source into the digest the model sees, plus the portable metadata
// that names it in a document. Everything goes through the injected Runtime.

import { loadSections, sourceKey, sourceLabel, describe } from "./sources.js";
import { buildDigest } from "./digest.js";
import { portableLabel } from "./format.js";

/**
 * The portable `source` metadata of a document. Never carries repo.top or any
 * home-directory path; only the source kind, its stable key, a human label,
 * the repository name and optional base/head refs.
 */
export function sourceMetaOf(repo, source, diff = {}) {
  const key = diff?.sk ?? sourceKey(source);
  const text = diff?.what && source?.kind !== "turn" ? diff.what : sourceLabel(source, repo);
  const label = portableLabel(text, [repo?.top]);
  const head = source?.head
    ?? source?.hash
    ?? (source?.kind === "branch" ? repo?.branch ?? null : null);
  return {
    kind: source?.kind,
    key,
    label,
    repoName: repo?.name ?? "",
    base: source?.base ?? null,
    head: head ?? null,
  };
}

/**
 * The diff of a source as it is now, parsed, with what the model would read:
 * the digest fields plus unread, sk, what and the portable source metadata.
 * Unread pseudo-files are appended exactly as the legacy engine did.
 */
export async function readDiff(runtime, repo, source) {
  const { sections, unread } = await loadSections(runtime.exec, repo.top, source);
  const digest = buildDigest(sections);
  for (const u of unread) {
    digest.files.push({
      path: u.path,
      oldPath: null,
      status: "added",
      binary: false,
      scope: "unread",
      hunks: [],
      generated: false,
      unread: u.why,
    });
  }
  const sk = sourceKey(source);
  const what = describe(source, repo);
  return {
    ...digest,
    unread,
    sk,
    what,
    sourceMeta: sourceMetaOf(repo, source, { sk, what }),
  };
}
