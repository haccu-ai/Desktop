import { totalmem } from "node:os";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { atomicReplaceFile } from "../../lib/atomic-file.mjs";
import { fileFactDigest, publicSelectionIdentity } from "./selection-state.mjs";
import { cpBasisArgs, fitsBudgets } from "./context-native.mjs";
import { extendedContexts } from "./context-extension.mjs";

const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const modelId = file => digest(file);
const selectionKey = model => digest([model.fileFactDigest, model.profile, model.context, model.devices]);
function planningBasis(snapshot) {
  const devices = snapshot.devices.map(({id, name, description, type, totalBytes}) => ({id, name, description, type, totalBytes}));
  // Compare installed capacity, not transient free RAM (checked separately).
  return digest([3, snapshot.projector?.key, snapshot.budgets?.ram?.totalBytes, cpBasisArgs(snapshot.devices, snapshot.selectedDeviceIds), fileFactDigest(snapshot.facts), devices, snapshot.selectedDeviceIds, snapshot.config]);
}

export function reusableProfile(record, current) {
  if (!record?.basis || !current.practical || record.basis !== planningBasis(current)) return null;
  const names = [...current.selectedDeviceIds.map(id => current.devices.find(device => device.id === id)?.name), "Host"];
  if (!Number.isSafeInteger(record.context) || record.context <= 0 || (record.context > current.facts.nativeContext && (record.profile !== "everyday" || !extendedContexts(current.facts).includes(record.context))) ||
      !["quick","everyday","long"].includes(record.profile)) return null;
  if (!Array.isArray(record.rows) || record.rows.length !== names.length || record.rows.some((row,index) => row?.name !== names[index]) ||
      !record.rows.every(row => Number.isSafeInteger(row.upperBytes) && row.upperBytes > 0) ||
      !fitsBudgets(record.rows, current.budgets)) return null;
  return { id: record.profile, context: record.context, available: true };
}

export function createRememberedModels(dataRoot, runtimeIdentity, primaryTotalRam = totalmem) {
  const path = join(dataRoot, "local-runtime", "remembered-models.json");
  async function records() {
    try {
      const entries = JSON.parse(await readFile(path, "utf8"));
      return Array.isArray(entries) ? entries.filter(item => typeof item?.file === "string" && item.id === modelId(item.file)) : [];
    }
    catch (error) { if (error.code === "ENOENT" || error instanceof SyntaxError) return []; throw error; }
  }
  let writes = Promise.resolve();
  const serial = task => { const run = writes.then(task); writes = run.catch(() => {}); return run; };
  async function rememberNow(candidate, qualification) {
    const existing = await records();
    const id = modelId(candidate.file);
    // Startup recovery can seed an existing installation without discarding
    // a measured profile saved by a previous successful load.
    const prior = existing.find(item => item.id === id);
    const binding = { selection: selectionKey(candidate), conversation: candidate.conversationDigest ?? candidate.qualifiedSelectionDigest };
    const ramBytes = qualification?.snapshot?.budgets?.ram?.totalBytes ?? await primaryTotalRam();
    if (!qualification && prior) {
      if (prior.ramBytes === ramBytes && prior.conversationBinding?.selection === binding.selection && prior.conversationBinding.conversation === binding.conversation) return;
      prior.ramBytes = ramBytes;
      prior.conversationBinding = binding;
      await atomicReplaceFile(path, JSON.stringify(existing));
      return;
    }
    const entry = { id, file: candidate.file, profile: candidate.profile, context: candidate.context,
      conversationBinding: binding, runtimeIdentity, ramBytes, basis: qualification ? planningBasis(qualification.snapshot) : null, rows: qualification?.rows };
    await atomicReplaceFile(path, JSON.stringify([entry, ...existing.filter(item => item.id !== id)]));
  }
  return {
    async ramChanged(candidate) {
      const row = (await records().catch(() => [])).find(item => item.id === modelId(candidate.file));
      // Older installations acquire a baseline after the first successful restore.
      return row?.conversationBinding?.selection === selectionKey(candidate) &&
        Number.isSafeInteger(row.ramBytes) && row.ramBytes > 0 && row.ramBytes !== await primaryTotalRam();
    },
    remember: (candidate, qualification) => serial(() => rememberNow(candidate, qualification)),
    // Registers a path only: no measurement, profile or conversation binding, so a later load fills those in.
    register: file => serial(async () => {
      const existing = await records();
      const id = modelId(file);
      if (existing.some(item => item.id === id)) return { id, added: false };
      await atomicReplaceFile(path, JSON.stringify([{ id, file }, ...existing]));
      return { id, added: true };
    }),
    async conversationDigest(candidate) {
      const entry = (await records()).find(row => row.id === modelId(candidate.file));
      const binding = entry?.conversationBinding;
      return binding?.selection === selectionKey(candidate) && /^[a-f0-9]{64}$/.test(binding.conversation) ? binding.conversation : undefined;
    },
    async list({includeFile = false} = {}) {
      const all = await records();
      return all.map(({id,file,conversationBinding}) => ({id, ...(includeFile && {file}),
        ...(/^[a-f0-9]{64}$/.test(conversationBinding?.conversation) ? {identity:publicSelectionIdentity(conversationBinding.conversation)} : {}),
        name:all.some(other => other.file !== file && basename(other.file) === basename(file)) ? file : basename(file)}));
    },
    async find(id) {
      const record = (await records()).find(item => item.id === id);
      if (!record) return null;
      return record.runtimeIdentity === runtimeIdentity ? record : {...record, basis:null};
    }
  };
}
