// Presentation is pinned independently of the inference runtime. These are
// unchanged vendor UI assets from the frozen contract's original vendor build.
import { readCheckedFile } from "../lib/checked-read.mjs";
import { bridgeReplacementCount } from "./stock-source-asset.mjs";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const hex = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const invalid = () => { throw new Error("MIRA_FROZEN_UI_PRESENTATION_INVALID"); };

export async function readFrozenUiPresentation(repoRoot, recipe) {
  let bytes;
  try { bytes = await readFile(join(repoRoot, "config/frozen-ui-presentation.json")); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
  const manifest = JSON.parse(bytes);
  const source = manifest?.source;
  if (manifest.schema !== "mira-frozen-ui-presentation-v1" || source?.component !== "llama-runtime-linux-x86_64-cuda" ||
      !hex(source.artifactId) || source.artifactId !== recipe.vendorArtifact || !bridgeReplacementCount(recipe.schema) ||
      source.rootSha256 !== recipe.rootSha256 || source.stockSha256 !== recipe.stockSha256 || source.serviceWorkerSha256 !== recipe.serviceWorkerSha256 ||
      !Array.isArray(manifest.assets) || !manifest.assets.length || manifest.assets.length > 150) invalid();
  const root = join(repoRoot, "vendor/ui-frozen", source.artifactId);
  const assets = new Map();
  let totalBytes = 0;
  for (const entry of manifest.assets) {
    if (typeof entry.url !== "string" || !/^\/[A-Za-z0-9_./-]*$/.test(entry.url) || entry.url.includes("..") || assets.has(entry.url) ||
        !hex(entry.sha256) || !hex(entry.compressedSha256) || entry.file !== `${entry.sha256}.gz` ||
        !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || entry.bytes > 16000000 ||
        typeof entry.contentType !== "string" || !entry.contentType || /[\r\n]/.test(entry.contentType)) invalid();
    totalBytes += entry.bytes;
    if (totalBytes > 64000000) invalid();
    const path = join(root, entry.file);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16000000) invalid();
    const compressed = await readCheckedFile(path, stat);
    if (hash(compressed) !== entry.compressedSha256) invalid();
    const body = gunzipSync(compressed, { maxOutputLength: 16000000 });
    if (body.length !== entry.bytes || hash(body) !== entry.sha256) invalid();
    assets.set(entry.url, Object.freeze({ body, contentType: entry.contentType, sha256: entry.sha256 }));
  }
  for (const [url, digest] of [["/", recipe.rootSha256], ["/sw.js", recipe.serviceWorkerSha256], [recipe.stockPath, recipe.stockSha256]]) {
    if (assets.get(url)?.sha256 !== digest) invalid();
  }
  return assets;
}
