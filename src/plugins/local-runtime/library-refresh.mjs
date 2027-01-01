import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

// The router only enumerates the root and one level. Reuse this change
// detection walk for nested candidates rather than scanning a second time.
async function generation(path) {
  const files = [], nested = [];
  async function visit(root, top) {
    for (const entry of await readdir(root,{withFileTypes:true})) {
      // Same as the Mac host: hidden entries are not library content.
      if (entry.name.startsWith(".")) continue;
      const file = join(root,entry.name);
      if (entry.isDirectory()) {
        try { await visit(file,false); }
        catch (error) { if (!["ENOENT","EACCES","EPERM","ENOTDIR"].includes(error.code)) throw error; }
      }
      else if (entry.isFile() && /\.gguf$/i.test(entry.name)) {
        let s;
        try { s = await stat(file); }
        catch (error) { if (["ENOENT","EACCES","EPERM","ENOTDIR"].includes(error.code)) continue; throw error; }
        if (!top) nested.push(file);
        files.push(JSON.stringify([file,s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs]));
      }
    }
  }
  try { await visit(path,true); }
  catch (error) {
    if (["ENOENT","ENOTDIR","EPERM","EACCES"].includes(error.code)) return {key:"offline:"+path,nested:[]};
    throw error;
  }
  return {key:JSON.stringify([path,files.sort()]),nested:nested.sort()};
}

export function libraryRefresh({router, capacity, preference, syncFolder, onScan}) {
  let last, inflight;
  async function check() {
    const path = await preference();
    if (!path) return;
    if (syncFolder) await syncFolder(path);
    const {key,nested} = await generation(path);
    if (key === last) return;
    const lease = capacity.acquire("reconfigure");
    try {
      if (await preference() !== path) return;
      await router.reloadModels();
      await onScan?.(path,nested);
      last = key;
    } finally { await capacity.release(lease); }
  }
  return () => inflight ??= check().catch(() => {
    // No new generation was acknowledged. Keep the last good catalogue
    // during active turns, disconnected drives or transient router failures.
  }).finally(() => { inflight = undefined; });
}
