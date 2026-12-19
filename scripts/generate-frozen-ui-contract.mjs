import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = {
  repository: "haccu-ai/MIRA-Legacy",
  ref: "335de648121c6b312f5154e13bfc9df8c2e4b97b",
};
const uiDir = resolve(repoRoot, "src/ui");
const files = [
  "config/product.json",
  "config/ui-text.json",
  "src/ui-assets.mjs",
  ...(await readdir(uiDir)).sort().map((name) => `src/ui/${name}`),
];
const inventory = await Promise.all(files.map(async (file) => {
  const bytes = await readFile(resolve(repoRoot, file));
  return { path: file, sha256: createHash("sha256").update(bytes).digest("hex") };
}));
await writeFile(resolve(repoRoot, "config/frozen-ui-contract.json"), `${JSON.stringify({ source, inventory }, null, 2)}\n`);
console.log(`wrote frozen UI contract with ${inventory.length} files`);
