// llama.cpp owns enumeration, shard selection and companion discovery. The
// stable link lets its running router switch libraries without copying weights.
import { randomUUID } from "node:crypto";
import { access, mkdir, readlink, realpath, rename, stat, symlink, unlink } from "node:fs/promises";
import { constants } from "node:fs";
import { basename, join, relative } from "node:path";
import { libraryRefresh } from "./library-refresh.mjs";
import { modelMembers } from "./model-facts.mjs";
import { createWeightHints } from "./weight-limit.mjs";
import { modelId } from "./remembered-models.mjs";
import { canonicalModelFile, createModelRegistration } from "./model-registration.mjs";

const unavailablePath = error => ["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(error.code);
const linkPath = root => join(root, "local-runtime", "library-directory");
const preferencePath = root => join(root, "local-runtime", "chosen-library");
async function target(link, fallback) {
  try { return await readlink(link); }
  catch (error) { if (error.code === "ENOENT") return fallback; throw error; }
}
async function point(link, path) {
  if (await target(link, null) === path) return;
  const pending = link + "." + randomUUID();
  await symlink(path, pending);
  try { await rename(pending, link); }
  finally { await unlink(pending).catch(error => { if (error.code !== "ENOENT") throw error; }); }
}
export async function prepareLibraryDirectory(root) {
  const empty = join(root, "models");
  await mkdir(empty, { recursive: true });
  await mkdir(join(root, "local-runtime"), { recursive: true, mode: 0o700 });
  const link = linkPath(root);
  const preferred = await target(preferencePath(root), empty);
  let available = false;
  try {
    available = (await stat(preferred)).isDirectory();
    await access(preferred, constants.R_OK | constants.X_OK);
  } catch (error) {
    if (!unavailablePath(error)) throw error;
    available = false;
  }
  // A disconnected drive must not prevent either startup or loading a file
  // elsewhere. Keep the actual preference so reconnecting restores discovery.
  await point(link, available ? preferred : empty);
  return link;
}
const option = (args, flag) => {
  const index = args.indexOf(flag);
  return index < 0 ? null : args[index + 1];
};
export function createModelLibrary({ dataRoot, router, pickDirectory, capacity, runFacts, ram, syncFolder }) {
  const preference = () => target(preferencePath(dataRoot), null);
  let supplement;
  async function onScan(root, paths) {
    const models = [];
    for (const file of paths) {
      const name = basename(file);
      // Same sidecar exclusions as pinned common/preset.cpp. Only the
      // first shard is selectable, via the existing explicit-file route.
      if (/mmproj|^(mtp|dspark|dflash)-|-(?!00001)\d{5}-of-\d{5}\.gguf$/i.test(name)) continue;
      try {
        if (await canonicalModelFile(file) !== file) continue;
        await modelMembers(file);
        models.push({id:modelId(file),name,file});
      } catch { /* A partial or inaccessible set is not a selectable model. */ }
    }
    supplement = {root,models};
  }
  const refresh = libraryRefresh({router, capacity, preference, syncFolder, onScan});
  const annotate = createWeightHints({runFacts,ram});
  async function entries(rows) {
    const root = dataRoot && await preference();
    const inside = file => !root || (file.startsWith(root.endsWith("/") ? root : root+"/") &&
      !relative(root,file).split("/").some(part => part.startsWith(".")));
    const items = [];
    for (const row of rows) {
      if (row.source !== "models_dir") continue;
      const args = row.status?.args || [];
      const path = option(args, "--model");
      if (!path || /-(?!00001)\d{5}-of-\d{5}\.gguf$/i.test(path)) continue;
      try {
        const file = await realpath(path);
        if (!inside(file)) continue;
        if (/-00001-of-\d{5}\.gguf$/i.test(file)) {
          try { await modelMembers(file); } catch { continue; }
        }
        const projectorPath = option(args, "--mmproj");
        let projector;
        if (projectorPath) {
          try {
            const resolved = await realpath(projectorPath);
            if (inside(resolved)) projector = resolved;
          } catch (error) { if (!unavailablePath(error)) throw error; }
        }
        items.push({ id:modelId(file), name:row.id, file, projector });
      } catch (error) { if (!unavailablePath(error)) throw error; }
    }
    if (root && supplement?.root === root) {
      const routed = new Set(items.map(item => item.id));
      for (const model of supplement.models) if (!routed.has(model.id)) items.push(model);
    }
    return items;
  }
  const inventory = async signal => entries(await router.models({ signal }));
  let choosing = false, registration;
  return {
    refresh,
    // The same native chooser as the folder picker, in file mode.
    registerFile(rememberedModels, signal) {
      registration ??= createModelRegistration({ rememberedModels, pickFile: pickDirectory });
      return registration.chooseFile(signal);
    },
    async choose(signal) {
      if (choosing) throw new Error("A folder chooser is already open.");
      choosing = true;
      try {
        const selection = await pickDirectory({signal, directory:true, currentLibrary:await preference()});
        if (!selection.stdout) return {cancelled:true};
        const path = await realpath(selection.stdout);
        if (!(await stat(path)).isDirectory()) throw new Error("Choose a folder.");
        const token = capacity.acquire("reconfigure");
        try {
          const preference = preferencePath(dataRoot);
          const previous = await target(preference, join(dataRoot, "models"));
          await access(path, constants.R_OK | constants.X_OK);
          await point(preference, path);
          try { await router.reloadModels({signal}); }
          catch (error) { await point(preference, previous); await router.reloadModels(); throw error; }
        } finally { await capacity.release(token); }
        // The durable preference now identifies the accepted nomination.
        // The same reconciliation runs at startup after an interrupted choice.
        if (syncFolder) await refresh();
        return {cancelled:false};
      } finally { choosing = false; }
    },
    async list(remembered) {
      if (!choosing && dataRoot) await refresh();
      const folder = dataRoot && await preference();
      // The vendor offers one model per immediate subdirectory. A file
      // explicitly picked by the user need not be one of those candidates.
      const result = new Map();
      for (const item of remembered) {
        if (folder && item.file?.startsWith(folder + "/")) {
          try { await modelMembers(item.file); } catch { continue; }
        }
        result.set(item.id,item);
      }
      const prior = new Map(remembered.map(item => [item.id,item]));
      for (const {id,name,file} of await inventory()) result.set(id,{...prior.get(id),id,name,file});
      const rows = [...result.values()].map(row => ({...row}));
      // Resolve collisions after merging explicit picks and vendor discoveries.
      // Keep paths relative to the authorised directory; never expose its prefix.
      if (folder) {
        const names = new Set(), duplicates = new Set();
        for (const {name} of rows) {
          if (names.has(name)) duplicates.add(name);
          names.add(name);
        }
        for (const row of rows) if (duplicates.has(row.name) && row.file) {
          const path = relative(folder,row.file);
          if (!path.startsWith("../")) row.name = path === row.name ? "./" + path : path;
        }
      }
      await annotate(rows);
      return rows.map(({file,...item}) => item);
    },
    async find(id) { return (await inventory()).find(item => item.id === id); },
    async projector(file, signal) { return (await inventory(signal)).find(item => item.file === file)?.projector; }
  };
}
