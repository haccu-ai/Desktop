import { readCheckedFile } from "../../lib/checked-read.mjs";
import { modelId } from "./remembered-models.mjs";
// local-runtime's backup part (O3): the remembered models list (not the
// models), GPU and model selection, and the models folder by its name only.
// A restore (O28) keeps only what fits this computer: a GPU selection the
// owner's own startup check would refuse, a selected model whose file is not
// here, and remembered models whose files are not here are listed, never set.
import { lstat, readlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileBackupPart } from "../../lib/backup-files.mjs";
import { evaluateRememberedStartupSelection } from "./gpu-policy.mjs";
import { readCycleADevices } from "./gpu-facts.mjs";

async function folderName(dataRoot) {
  try { return { name: basename(await readlink(join(dataRoot, "local-runtime", "chosen-library"))) }; }
  catch (error) { if (error?.code === "ENOENT" || error?.code === "EINVAL") return null; throw error; }
}
async function isFile(path) {
  try { return typeof path === "string" && path.length > 0 && (await lstat(path)).isFile(); } catch { return false; }
}
const parse = (bytes) => { try { return JSON.parse(bytes.toString("utf8")); } catch { return null; } };

// The GPU selection and the model chosen on it go together; a selection naming GPUs that are not here takes both out.
async function fitSelection({ files }, devices, signal) {
  const notHere = [];
  const gpu = files.get("gpu-selection.json");
  if (gpu) {
    let found = [];
    try { found = await devices(signal); } catch (error) { signal?.throwIfAborted(); found = []; }
    const { reason } = evaluateRememberedStartupSelection(gpu, found);
    if (reason !== null && reason !== "NOT_REMEMBERED") {
      const preference = parse(gpu);
      const names = Array.isArray(preference?.inventory) ? preference.inventory.filter((item) => preference.selected?.includes(item?.id)).map((item) => item.name) : [];
      notHere.push(...(names.length ? names : [""]));
      for (const relative of files.keys()) files.set(relative, null);
      return { files, notHere };
    }
  }
  const selection = files.get("local-runtime/model-selection.json");
  if (selection) {
    const file = parse(selection)?.file;
    if (!(await isFile(file))) { files.set("local-runtime/model-selection.json", null); notHere.push(typeof file === "string" ? basename(file) : ""); }
  }
  return { files, notHere };
}

async function fitRemembered({ files, exact }) {
  const bytes = files.get("local-runtime/remembered-models.json");
  const entries = bytes ? parse(bytes) : null;
  if (!Array.isArray(entries)) return { files, notHere: [] };
  const kept = [], notHere = [];
  for (const entry of entries) (await isFile(entry?.file) ? kept : notHere).push(entry);
  // Exact validation of a saved original must preserve its encoding,
  // including an empty list. An empty incoming backup still offers nothing.
  if (!exact || notHere.length) files.set("local-runtime/remembered-models.json", kept.length ? Buffer.from(JSON.stringify(kept)) : null);
  return { files, notHere: notHere.map((entry) => (typeof entry?.file === "string" ? basename(entry.file) : "")) };
}

// The backup list describes the saved selection, not all devices currently installed.
async function gpuDescription(dataRoot, signal) {
  const path = join(dataRoot, "gpu-selection.json");
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > 1024 * 1024) return "";
    const preference = parse(await readCheckedFile(path, info, undefined, signal));
    if (!Array.isArray(preference?.inventory) || !Array.isArray(preference.selected)) return "";
    const names = new Map();
    for (const item of preference.inventory) {
      if (!item?.name || typeof item.name !== "string" || !preference.selected.includes(item.id)) continue;
      names.set(item.name, (names.get(item.name) ?? 0) + 1);
    }
    return [...names].map(([name, count]) => count === 1 ? name : name + " × " + count).join(", ");
  } catch { signal?.throwIfAborted(); return ""; }
}

// `runFacts` is the vendor helper the startup chooser reads this computer's GPUs with; without it no GPU counts as here.
export function createLocalRuntimeBackup({ dataRoot, readImportRecovery, runFacts }) {
  const devices = (signal) => (typeof runFacts === "function" ? readCycleADevices({ runFacts, signal }) : Promise.resolve([]));
  const part = fileBackupPart({ dataRoot, readImportRecovery, owner: "local-runtime", items: async () => [
  { kind: "models", id: "remembered", labelKey: "backup.remembered", meta: { key: "backup.rememberedMeta" }, files: ["local-runtime/remembered-models.json"], fit: fitRemembered,
    validate: value => Array.isArray(value) && value.every(row => typeof row?.file === "string" && row.id === modelId(row.file)) },
  { kind: "computer", id: "gpu", labelKey: "backup.gpu", files: ["gpu-selection.json", "local-runtime/model-selection.json"], validate: (value, relative) => relative === "gpu-selection.json" ? value.v === 1 && typeof value.remember === "boolean" : typeof value.file === "string",
    fit: (found, signal) => fitSelection(found, devices, signal) },
  { kind: "computer", id: "modelsFolder", labelKey: "backup.modelsFolder", meta: { key: "backup.modelsFolderMeta" }, data: () => folderName(dataRoot) },
] });
  return Object.freeze({ ...part, async list(signal, capture) {
    const rows = await part.list(signal, capture);
    const gpu = rows.find(row => row.id === "gpu");
    if (gpu) gpu.meta = { description: await gpuDescription(dataRoot, signal) };
    return rows;
  } });
}
