export const STORE_LIMIT_BYTES = 96 * 1024 * 1024;
export const profileError = (code, status = 400, effect) => Object.assign(new Error(code), { code, status, ...(effect ? { effect } : {}) });
export function exactObject(value, required, optional = []) {
  if (!value || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype ||
      required.some((key) => !Object.hasOwn(value, key)) ||
      Object.keys(value).some((key) => !required.includes(key) && !optional.includes(key))) throw profileError("PROVIDER_MODEL_INPUT_INVALID");
}
export function modelId(value) {
  if (typeof value !== "string" || !value.trim() || [...value].length > 512 || /[\u0000-\u001f\u007f-\u009f]/u.test(value)) throw profileError("PROVIDER_MODEL_INPUT_INVALID");
  return value;
}
export function normalizeProfileFields(value) {
  exactObject(value, ["name", "baseUrl", "authMode"]);
  if (typeof value.name !== "string" || !value.name.trim() || [...value.name.trim()].length > 256 || !["none", "api-key"].includes(value.authMode)) throw profileError("PROVIDER_INPUT_INVALID");
  let url;
  try {
    if (typeof value.baseUrl !== "string") throw new Error();
    url = new URL(value.baseUrl.trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.href.includes("?") || url.href.includes("#")) throw new Error();
    if (url.pathname !== "/") url.pathname = url.pathname.replace(/\/+$/, "");
  } catch { throw profileError("PROVIDER_INPUT_INVALID"); }
  return Object.freeze({ name: value.name.trim(), baseUrl: url.href.replace(/\/$/, ""), authMode: value.authMode });
}
export function limits(row) {
  const C = row.contextWindow ?? 0, M = row.maxTokens ?? 0;
  if ([C, M].some((value) => !Number.isSafeInteger(value) || value < 0) ||
      ((C === 0) !== (M === 0)) || M > C) throw profileError("PROVIDER_MODEL_INPUT_INVALID");
  return { contextWindow: C, maxTokens: M };
}
// Pi 1.5 Model.input and openai-completions own image serialization.
// Compatible endpoints expose IDs only: preserve explicit user metadata,
// default old profiles to text, and never infer vision from a model name.
export function inputModalities(value = ["text"]) {
  if (!Array.isArray(value) || !(value.length === 1 && value[0] === "text" || value.length === 2 && value[0] === "text" && value[1] === "image")) throw profileError("PROVIDER_MODEL_INPUT_INVALID");
  return Object.freeze([...value]);
}
export function frozenRow(row, origin) {
  return Object.freeze({ id: modelId(row.id), ...limits(row), origin, ...(row.generation ? {generation:true} : {}), ...(row.transcription === true ? {transcription:true} : {}), reasoning: row.reasoning === true, input: inputModalities(row.input) });
}
export function validateProfileStore(value) {
  exactObject(value, ["schemaVersion", "profiles"]);
  if (value.schemaVersion !== 1 || !Array.isArray(value.profiles)) throw profileError("PROVIDER_MODEL_INPUT_INVALID");
  if (value.profiles.length > 64) throw profileError("PROVIDER_PROFILE_LIMIT");
  const ids = new Set();
  const profiles = value.profiles.map((profile) => {
    exactObject(profile, ["id", "name", "baseUrl", "authMode", "revision", "models", "excludedDiscoveredIds"], ["disconnected"]);
    if ("disconnected" in profile && typeof profile.disconnected !== "boolean") throw profileError("PROVIDER_MODEL_INPUT_INVALID");
    if (typeof profile.id !== "string" || !/^mira-compatible-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(profile.id) || ids.has(profile.id)) throw profileError("PROVIDER_MODEL_INPUT_INVALID");
    ids.add(profile.id);
    const fields = normalizeProfileFields({ name: profile.name, baseUrl: profile.baseUrl, authMode: profile.authMode });
    if (fields.name !== profile.name || fields.baseUrl !== profile.baseUrl || !Number.isSafeInteger(profile.revision) || profile.revision < 0) throw profileError("PROVIDER_MODEL_INPUT_INVALID");
    if (!Array.isArray(profile.models) || !Array.isArray(profile.excludedDiscoveredIds)) throw profileError("PROVIDER_MODEL_INPUT_INVALID");
    if (profile.models.length > 512 || profile.excludedDiscoveredIds.length > 512) throw profileError("PROVIDER_PROFILE_LIMIT");
    const modelIds = new Set();
    const models = profile.models.map((row) => {
      exactObject(row, ["id", "contextWindow", "maxTokens", "origin", "reasoning", "input"], ["transcription","generation"]);
      if (modelIds.has(row.id) || !["user", "discovered"].includes(row.origin) || typeof row.reasoning !== "boolean" || ("generation" in row && typeof row.generation !== "boolean") || ("transcription" in row && typeof row.transcription !== "boolean") ||
          !Number.isSafeInteger(row.contextWindow) || !Number.isSafeInteger(row.maxTokens)) throw profileError("PROVIDER_MODEL_INPUT_INVALID");
      modelIds.add(row.id); return frozenRow(row, row.origin);
    });
    const exclusions = profile.excludedDiscoveredIds.map(modelId);
    if (new Set(exclusions).size !== exclusions.length || exclusions.some((id) => modelIds.has(id))) throw profileError("PROVIDER_MODEL_INPUT_INVALID");
    return Object.freeze({ id: profile.id, ...fields, ...(profile.disconnected ? { disconnected: true } : {}), revision: profile.revision, models: Object.freeze(models), excludedDiscoveredIds: Object.freeze(exclusions) });
  });
  const result = Object.freeze({ schemaVersion: 1, profiles: Object.freeze(profiles) });
  if (Buffer.byteLength(JSON.stringify(result), "utf8") + 1 > STORE_LIMIT_BYTES) throw profileError("PROVIDER_PROFILE_LIMIT");
  return result;
}
export function serializeProfileStore(value) { return Buffer.from(JSON.stringify(validateProfileStore(value)) + "\n", "utf8"); }
export function nextProfileRevision(profile) {
  if (!Number.isSafeInteger(profile.revision) || profile.revision < 0) throw profileError("PROVIDER_MODEL_INPUT_INVALID");
  if (profile.revision === Number.MAX_SAFE_INTEGER) throw profileError("PROVIDER_PROFILE_REVISION_EXHAUSTED", 409);
  return profile.revision + 1;
}
