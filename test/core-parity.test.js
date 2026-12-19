import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { buildDigest } from "../packages/core/src/digest.js";
import { buildPrompt } from "../packages/core/src/prompt.js";
import { schemaFor } from "../packages/core/src/walkthrough.js";
import { cacheKey } from "../packages/core/src/cache.js";
import { jobScript } from "../packages/core/src/job.js";

// Frozen baseline: extracting core and vendoring it into the Herdr mod must
// not change a byte of what Claude and pi are sent, asked or keyed by.
const sha = (text) => createHash("sha256").update(text).digest("hex");

const patch = `diff --git a/src/add.js b/src/add.js
index 1111111..2222222 100644
--- a/src/add.js
+++ b/src/add.js
@@ -1,3 +1,7 @@ function add(a, b) {
   const sum = a + b;
+  if (Number.isNaN(sum)) {
+    throw new Error("bad input");
+  }
   return sum;
 }
diff --git a/src/new.js b/src/new.js
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/new.js
@@ -0,0 +1,2 @@
+export const name = "new";
+export const ready = true;
`;

test("digest, prompt, schema, cache key and job scripts stay byte-identical", () => {
  const digest = buildDigest([{ scope: "working", patch }]);
  const prompt = buildPrompt({
    digest: digest.text,
    fileCount: digest.fileCount,
    hunkCount: digest.hunkCount,
    what: "Uncommitted changes",
    language: "en",
  });

  assert.equal(sha(digest.text), "80e8d4ddd926e6ea56e1b60163ea759e932c580763b579ea0767bb0d5f3b8c0c");
  assert.equal(sha(prompt.prompt), "4df1052438ba4def1c4eb3d81ada8361a4405097a2f4b4a9882fb50f0343673d");
  assert.equal(sha(prompt.system), "9d238dd47fe0ff741c0b7161f1f58c79373a43f2868595a5876028665256b356");
  assert.equal(sha(JSON.stringify(schemaFor(false))), "7f437f45fc9bb8af83c633a878bfc470e6ae63fc63e8c81fe2af1aebcbd7e15e");
  assert.equal(sha(JSON.stringify(schemaFor(true))), "1fda8843d13c7742176f1a1ec6be0542f9d66716e427e240f58aa6fad1df2803");
  assert.equal(cacheKey({ top: "/repo", files: digest.files, source: "uncommitted", model: "haiku", language: "en", preferences: "", task: "" }), "040c1ebcac89d20ae975b325abfd");
  assert.equal(sha(jobScript("claude")), "b5b8abee5c9e7c2b10fb720f66f026f65e12417260c8b3ea8a8955001c58e5a8");
  assert.equal(sha(jobScript("pi")), "61984adeffa11e7780c38510a31454e7c29437b4b45ac31804c5914915b02d2d");
});
