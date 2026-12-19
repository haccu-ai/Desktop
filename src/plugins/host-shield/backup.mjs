import { parseLocationRegistry } from "./location-registry.mjs";
// host-shield's backup part (O3): folder permissions, which a restore asks about first.
// A restore (O28) keeps only the folders that exist on this computer and lists
// the rest; the owner reconciles each kept folder with its usual checks at start.
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { countIn, fileBackupPart } from "../../lib/backup-files.mjs";

async function isDirectory(path) {
  try { return typeof path === "string" && path.length > 0 && (await lstat(path)).isDirectory(); } catch { return false; }
}

async function fitFolders({ files }) {
  const relative = "host-shield/locations.json", bytes = files.get(relative);
  let registry = null;
  try { registry = bytes ? JSON.parse(bytes.toString("utf8")) : null; } catch { registry = null; }
  if (!Array.isArray(registry?.locations)) return { files, notHere: [] };
  const kept = [], notHere = [];
  for (const row of registry.locations) (await isDirectory(row?.displayPath) ? kept : notHere).push(row);
  // A valid registry (including an empty one) is already portable. Keep its
  // exact bytes so the owner's line ending survives comparison and undo.
  if (notHere.length) files.set(relative, kept.length ? Buffer.from(JSON.stringify({ ...registry, locations: kept }) + "\n") : null);
  return { files, notHere: notHere.map((row) => (typeof row?.displayPath === "string" ? row.displayPath : "")) };
}

export const createHostShieldBackup = ({ dataRoot, readImportRecovery }) => fileBackupPart({ dataRoot, readImportRecovery, owner: "host-shield", items: async () => [
  { kind: "computer", id: "folders", labelKey: "backup.folders", validate: value => parseLocationRegistry(value),
    files: ["host-shield/locations.json"], fit: fitFolders,
    meta: { key: "backup.foldersMeta", values: [await countIn(join(dataRoot, "host-shield", "locations.json"), (value) => value.locations)] } },
] });
