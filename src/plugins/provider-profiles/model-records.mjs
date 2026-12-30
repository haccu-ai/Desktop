import { exactObject, frozenRow, modelId, profileError } from "./profile-schema.mjs";

// current is an immutable validated profile captured under the global mutation claim.
export function replaceModelRecords(current, body, observed) {
  exactObject(body, ["models"]);
  if (!Array.isArray(body.models)) throw profileError("PROVIDER_MODEL_INPUT_INVALID");
  if (body.models.length > 512) throw profileError("PROVIDER_PROFILE_LIMIT");
  const old = new Map(current.models.map((row) => [row.id, row]));
  const included = new Set();
  const models = body.models.map((row) => {
    exactObject(row, ["id"], ["name", "contextWindow", "maxTokens", "reasoning", "input", "origin", "transcription","generation"]);
    modelId(row.id);
    if (included.has(row.id)) throw profileError("PROVIDER_MODEL_INPUT_INVALID");
    included.add(row.id);
    if (Object.hasOwn(row, "name")) modelId(row.name);
    if (Object.hasOwn(row, "origin") && !["user", "discovered"].includes(row.origin)) throw profileError("PROVIDER_MODEL_INPUT_INVALID");
    if ((Object.hasOwn(row, "reasoning") && typeof row.reasoning !== "boolean") ||
        (Object.hasOwn(row,"generation") && typeof row.generation !== "boolean") || (Object.hasOwn(row, "transcription") && typeof row.transcription !== "boolean") ||
        (Object.hasOwn(row, "input") && (!Array.isArray(row.input) || !(row.input.length === 1 && row.input[0] === "text" || row.input.length === 2 && row.input[0] === "text" && row.input[1] === "image"))) ||
        row.contextWindow === null || row.maxTokens === null) throw profileError("PROVIDER_MODEL_INPUT_INVALID");
    const prior = old.get(row.id);
    const evidence = observed?.id === row.id ? observed : prior;
    return frozenRow({...row, reasoning:evidence?.reasoning, generation:evidence?.generation, transcription:evidence?.transcription}, prior?.origin ?? "user");
  });
  const excluded = new Set(current.excludedDiscoveredIds);
  for (const row of current.models) if (row.origin === "discovered" && !included.has(row.id)) excluded.add(row.id);
  for (const id of included) excluded.delete(id);
  if (excluded.size > 512) throw profileError("PROVIDER_PROFILE_LIMIT");
  return Object.freeze({ models: Object.freeze(models), excludedDiscoveredIds: Object.freeze([...excluded]) });
}

// ids is the complete already-fetched SDK observation; no metadata is inferred.
export function mergeDiscoveredIds(current, ids) {
  if (!Array.isArray(ids)) throw profileError("PROVIDER_MODEL_INPUT_INVALID");
  if (ids.length > 512) throw profileError("PROVIDER_PROFILE_LIMIT");
  const seen = new Set();
  for (const entry of ids) { const id = typeof entry === "string" ? entry : entry.id; modelId(id); if (seen.has(id)) throw profileError("PROVIDER_MODEL_INPUT_INVALID"); seen.add(id); }
  const old = new Map(current.models.map((row) => [row.id, row]));
  const excluded = new Set(current.excludedDiscoveredIds);
  const observations = new Map(ids.filter(entry => typeof entry === "object").map(entry => [entry.id, entry]));
  const models = current.models.map(row => {
    const observation = observations.get(row.id);
    if (!observation) return row.generation || row.transcription ? frozenRow({...row,generation:false,transcription:false},row.origin) : row;
    return frozenRow({...row, reasoning:observation.reasoning ?? row.reasoning,
      generation:observation.generation === true, transcription:observation.transcription === true, input:observation.input ?? row.input}, row.origin);
  });
  for (const entry of ids) {
    const id = typeof entry === "string" ? entry : entry.id;
    if (!excluded.has(id) && !old.has(id)) models.push(frozenRow({ id, input: entry.input, reasoning: entry.reasoning, generation:entry.generation, transcription: entry.transcription }, "discovered"));
  }
  if (models.length > 512) throw profileError("PROVIDER_PROFILE_LIMIT");
  return Object.freeze({ models: Object.freeze(models), excludedDiscoveredIds: current.excludedDiscoveredIds });
}
