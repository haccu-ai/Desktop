// Presentation is pinned independently of the inference runtime. These are
// unchanged vendor UI assets from the frozen contract's original vendor build.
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
      !hex(source.artifactId) || source.artifactId !== recipe.vendorArtifact || !["mira-stock-source-bridge-v4","mira-stock-source-bridge-v6","mira-stock-source-bridge-v7","mira-stock-source-bridge-v8","mira-stock-source-bridge-v9","mira-stock-source-bridge-v10","mira-stock-source-bridge-v11","mira-stock-source-bridge-v12","mira-stock-source-bridge-v13","mira-stock-source-bridge-v14","mira-stock-source-bridge-v15","mira-stock-source-bridge-v16","mira-stock-source-bridge-v17","mira-stock-source-bridge-v18","mira-stock-source-bridge-v19","mira-stock-source-bridge-v20","mira-stock-source-bridge-v21","mira-stock-source-bridge-v22","mira-stock-source-bridge-v23","mira-stock-source-bridge-v24"].includes(recipe.schema) ||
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
    const compressed = await readFile(path);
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
