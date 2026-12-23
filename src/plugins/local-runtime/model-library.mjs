// llama.cpp owns enumeration, shard selection and companion discovery. The
// stable link lets its running router switch libraries without copying weights.
import { randomUUID } from "node:crypto";
import { access, mkdir, readlink, realpath, rename, stat, symlink, unlink } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { modelId } from "./remembered-models.mjs";
import { createModelRegistration } from "./model-registration.mjs";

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
export function createModelLibrary({ dataRoot, router, pickDirectory, capacity }) {
  async function entries(rows) {
    const items = [];
    for (const row of rows) {
      if (row.source !== "models_dir") continue;
      const args = row.status?.args || [];
      const path = option(args, "--model");
      if (!path || /-(?!00001)\d{5}-of-\d{5}\.gguf$/i.test(path)) continue;
      try {
        const file = await realpath(path);
        const projectorPath = option(args, "--mmproj");
        items.push({ id:modelId(file), name:row.id, file, projector:projectorPath && await realpath(projectorPath) });
      } catch (error) { if (!unavailablePath(error)) throw error; }
    }
    return items;
  }
  const inventory = async signal => entries(await router.models({ signal }));
  let choosing = false, registration;
  return {
    // The same native chooser as the folder picker, in file mode.
    registerFile(rememberedModels, signal) {
      registration ??= createModelRegistration({ rememberedModels, pickFile: pickDirectory });
      return registration.chooseFile(signal);
    },
    async choose(signal) {
      if (choosing) throw new Error("A folder chooser is already open.");
      choosing = true;
      try {
        const selection = await pickDirectory({signal, directory:true});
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
        return {cancelled:false};
      } finally { choosing = false; }
    },
    async list(remembered) {
      const result = new Map(remembered.map(item => [item.id,item]));
      for (const {id,name} of await inventory()) result.set(id,{...result.get(id),id,name});
      return [...result.values()];
    },
    async find(id) { return (await inventory()).find(item => item.id === id); },
    async projector(file, signal) { return (await inventory(signal)).find(item => item.file === file)?.projector; }
  };
}
