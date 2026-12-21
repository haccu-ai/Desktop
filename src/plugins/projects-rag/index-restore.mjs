import { lstat, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { readCheckedFile } from "../../lib/checked-read.mjs";

// Only derived index entries are disposable. Do not remove a replacement
// just because an earlier file with the same name could not be restored.
export async function restoreIndexRecords(root, catalog, validRecord, derived) {
  for (const name of await readdir(root)) {
    if (!/^[0-9a-f-]{36}\.json$/.test(name)) continue;
    const path = join(root, name);
    const info = await lstat(path);
    if (info.isFile()) {
      let record;
      try { record = JSON.parse(await readCheckedFile(path, info, "utf8")); }
      catch (error) {
        if (!(error instanceof SyntaxError)) continue;
      }
      if (record && validRecord(record) && record.source.id === name.slice(0, -5) &&
          catalog.snapshot().sources.some(row => row.id === record.source.id)) {
        derived.set(record.source.id, record);
        continue;
      }
    }
    const current = await lstat(path).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    if (current?.dev === info.dev && current.ino === info.ino && current.ctimeMs === info.ctimeMs)
      await rm(path, { force: true });
  }
}
