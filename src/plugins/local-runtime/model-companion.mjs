// A shared Models directory can contain unrelated models. Prefer a uniquely
// named companion; accept a generic projector only in a single-model folder.
import { basename, dirname, join } from "node:path";

const stem = name => name.toLowerCase().replace(/\.gguf$/, "")
  .replace(/-\d{5}-of-\d{5}$/, "").replace(/[-.](?:ud-)?(?:i?q\d[\w-]*|bf16|f16|f32)$/, "");

export async function findModelProjector(facts, fs, vendorPath) {
  if (vendorPath) return projectorFacts(vendorPath, fs);
  const directory = dirname(facts.canonicalFile);
  let entries;
  try { entries = await fs.readdir(directory, { withFileTypes: true }); }
  catch (error) {
    // A file may be readable even when its parent cannot be listed.
    if (error.code === "EACCES" || error.code === "EPERM") return null;
    throw error;
  }
  const files = entries.filter(entry => entry.isFile() && /\.gguf$/i.test(entry.name));
  const projectors = files.filter(entry => /^mmproj[-.]/i.test(entry.name));
  const modelStem = stem(basename(facts.canonicalFile));
  const matched = projectors.filter(entry => stem(entry.name.replace(/^mmproj[-.]/i, "")) === modelStem);
  const modelFiles = new Set(facts.members.map(member => basename(member.path)));
  const soleModel = entries.every(entry => !/\.gguf$/i.test(entry.name) || /^mmproj[-.]/i.test(entry.name) || modelFiles.has(entry.name));
  const generic = /^mmproj(?:[-.]model)?(?:[-.](?:bf16|f16|f32|i?q\d[\w-]*))?\.gguf$/i;
  let [companion] = matched;
  if (matched.length !== 1) {
    if (!soleModel || projectors.length !== 1 || !generic.test(projectors[0].name)) return null;
    [companion] = projectors;
  }
  return projectorFacts(join(directory, companion.name), fs);
}

async function projectorFacts(path, fs) {
  const stat = await fs.lstat(path);
  if (!stat.isFile()) return null;
  return { path, dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs };
}
