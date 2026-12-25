import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

// Match the depth of common_preset_context::load_from_models_dir. This is
// change detection only. The vendor still owns model and projector discovery.
async function generation(path) {
  const files = [];
  async function visit(root, descend) {
    for (const entry of await readdir(root,{withFileTypes:true})) {
      const file = join(root,entry.name);
      if (descend && entry.isDirectory()) {
        try { await visit(file,false); }
        catch (error) { if (!["ENOENT","EACCES","EPERM","ENOTDIR"].includes(error.code)) throw error; }
      }
      else if (entry.isFile() && /\.gguf$/i.test(entry.name)) {
        const s = await stat(file);
        files.push(JSON.stringify([file,s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs]));
      }
    }
  }
  try { await visit(path,true); }
  catch (error) {
    if (["ENOENT","ENOTDIR","EPERM","EACCES"].includes(error.code)) return "offline:"+path;
    throw error;
  }
  return JSON.stringify([path,files.sort()]);
}

export function libraryRefresh({router, capacity, preference, syncFolder}) {
  let last, inflight;
  async function check() {
    const path = await preference();
    if (!path) return;
    if (syncFolder) await syncFolder(path);
    const key = await generation(path);
    if (key === last) return;
    const lease = capacity.acquire("reconfigure");
    try {
      if (await preference() !== path) return;
      await router.reloadModels();
      last = key;
    } finally { await capacity.release(lease); }
  }
  return () => inflight ??= check().catch(() => {
    // No new generation was acknowledged. Keep the last good catalogue
    // during active turns, disconnected drives or transient router failures.
  }).finally(() => { inflight = undefined; });
}
