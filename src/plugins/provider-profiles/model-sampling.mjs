import { join } from "node:path";
import { readPrivateProfileBytes } from "./profile-store.mjs";
import { atomicReplaceFile } from "../../lib/atomic-file.mjs";
import { exactObject, modelId, profileError } from "./profile-schema.mjs";

const common = { temperature:[0,2], top_p:[0,1], frequency_penalty:[-2,2], presence_penalty:[-2,2] };
export function advertisedDefaults(params) {
  return Object.fromEntries(Object.entries(common).flatMap(([key,[min,max]]) => {
    const value = params?.[key];
    return Number.isFinite(value) && value >= min && value <= max ? [[key,value]] : [];
  }));
}
const local = { ...common, top_k:[0,200,true], min_p:[0,1], repeat_penalty:[0,2], repeat_last_n:[-1,65536,true] };
const invalid = () => { throw profileError("PROVIDER_MODEL_INPUT_INVALID"); };
const compatible = id => typeof id === "string" && /^mira-compatible-[a-f0-9-]{36}$/.test(id);
const key = (provider, model) => JSON.stringify([provider,model]);

// Validate both the wire request and the persisted values. Pi spreads sampling
// parameters into a request, so this is deliberately a closed numeric vocabulary.
export function samplingRecord(input) {
  exactObject(input, ["provider","model","values"]);
  const {provider, model, values} = input;
  const isLocal = provider === "local-runtime";
  modelId(model);
  if (isLocal ? !/^[a-f0-9]{64}$/.test(model) : !compatible(provider)) invalid();
  const fields = isLocal ? local : common;
  exactObject(values, [], Object.keys(fields));
  for (const [field,value] of Object.entries(values)) {
    const [min,max,integer] = fields[field];
    if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) invalid();
  }
  return Object.freeze({provider,model,values:Object.freeze({...values})});
}

export function createModelSampling({ dataRoot, operations, readProfile, hasLocal, localKey }) {
  const file = join(dataRoot,"model-sampling.json");
  let entries = new Map(), unavailable = false;
  async function load() {
    try {
      const raw = await readPrivateProfileBytes(file);
      if (raw.length > 4194304) invalid();
      const rows = JSON.parse(raw);
      if (!Array.isArray(rows)) invalid();
      const next = new Map();
      for (const row of rows) {
        const record = samplingRecord(row);
        if (next.has(key(record.provider,record.model)) || !Object.keys(record.values).length) invalid();
        next.set(key(record.provider,record.model),record);
      }
      entries = next;
    } catch (error) {
      if (error.code !== "ENOENT") unavailable = true;
    }
  }
  function list() {
    operations.assertCurrent();
    if (unavailable) throw profileError("PROVIDER_PROFILE_STATE_UNAVAILABLE",503);
    return [...entries.values()];
  }
  function save(input,{signal}={}) {
    if (unavailable) throw profileError("PROVIDER_PROFILE_STATE_UNAVAILABLE",503);
    const record = samplingRecord(input);
    const {provider,model,values} = record;
    const lock = operations.reserveMutation(provider,{signal});
    return operations.track((async () => {
      try {
        if (provider === "local-runtime" ? !await hasLocal(model) :
            !readProfile(provider).models.some(row => row.id === model && row.contextWindow > 0 && row.maxTokens > 0)) invalid();
        lock.assertCurrent();
        const next = new Map(entries);
        if (Object.keys(values).length) next.set(key(provider,model),record);
        else next.delete(key(provider,model));
        const raw = JSON.stringify([...next.values()]);
        if (Buffer.byteLength(raw)>4194304) throw profileError("PROVIDER_PROFILE_LIMIT");
        try { await atomicReplaceFile(file,raw,{signal:lock.signal,fsOps:{readFile:readPrivateProfileBytes}}); }
        catch (error) {
          if (error.atomicFileEffects?.renamed) {
            unavailable = true;
            entries.clear();
            throw profileError("PROVIDER_PROFILE_DURABILITY_UNCERTAIN",503);
          }
          throw profileError("PROVIDER_PROFILE_STATE_UNAVAILABLE",503);
        }
        entries = next;
        return record;
      } finally { lock.release(); }
    })());
  }
  function samplingFor(model) {
    if (!entries.size || model.api !== "openai-completions") return;
    if (model.provider === "llama.cpp") return entries.get(key("local-runtime",localKey(model)))?.values;
    if (compatible(model.provider)) return entries.get(key(model.provider,model.id))?.values;
  }
  return Object.freeze({load,list,save,samplingFor});
}
