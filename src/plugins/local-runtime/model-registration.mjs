// Adds a GGUF path to the remembered models without loading, measuring or copying it.
import { open, realpath, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const shard = /^(.+)-(\d{5})-of-(\d{5})(\.gguf)$/i;
const rejection = code => Object.assign(new Error(code), { code });
const unreachable = error => ["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(error.code);

async function hasGgufHeader(file) {
  const handle = await open(file, "r");
  try {
    const magic = Buffer.alloc(4);
    const { bytesRead } = await handle.read(magic, 0, 4, 0);
    return bytesRead === 4 && magic.toString("latin1") === "GGUF";
  } finally { await handle.close(); }
}

// A split model is registered by its first part, as the model library lists it.
export async function canonicalModelFile(selected) {
  try {
    let file = await realpath(selected);
    const part = shard.exec(basename(file));
    if (part && part[2] !== "00001") file = await realpath(join(dirname(file), `${part[1]}-00001-of-${part[3]}${part[4]}`));
    if (!(await stat(file)).isFile() || !(await hasGgufHeader(file))) throw rejection("LOCAL_MODEL_FILE_NOT_GGUF");
    return file;
  } catch (error) {
    if (unreachable(error)) throw rejection("LOCAL_MODEL_FILE_MISSING");
    throw error;
  }
}

export function createModelRegistration({ rememberedModels, pickFile }) {
  let choosing = false;
  return {
    async chooseFile(signal) {
      if (choosing) throw rejection("LOCAL_MODEL_PICKER_BUSY");
      choosing = true;
      try {
        const selection = await pickFile({ signal });
        const selected = selection.stdout?.trim();
        if (!selected) return { cancelled: true };
        const { id, added } = await rememberedModels.register(await canonicalModelFile(selected));
        return { cancelled: false, id, added };
      } finally { choosing = false; }
    }
  };
}
