import { knownImageProvider } from "../../lib/image-routes.mjs";
import { decodeTargetIdentity } from "../../lib/model-target-identity.mjs";
const knownShape = (value,size) => Object.keys(value).length === size + Number(Object.hasOwn(value,"account")) &&
  (!Object.hasOwn(value,"account") || (typeof value.account === "string" && /^[a-f0-9]{64}$/.test(value.account)));
const connected = value => value?.kind === "connected" && knownShape(value,2) && decodeTargetIdentity(value.identity);
const compatibleProfile = /^mira-compatible-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// The role owner checks the live transcription option at assignment and the
// provider rechecks it at use. Only these targets have an ASR route.
const connectedAsr = value => {
  const identity = connected(value);
  return identity?.k === "l" || identity?.k === "h" && (compatibleProfile.test(identity.p) || identity.p==="openai" && identity.m==="gpt-transcribe");
};
const local = (value, modelAssetId, projectorAssetId) =>
  value !== null && typeof value === "object" && !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).length === 3 && value.kind === "local" &&
  value.modelAssetId === modelAssetId && value.projectorAssetId === projectorAssetId;
const imageGeneration = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype &&
  knownShape(value,3) && typeof value.credentialProfileId === "string" &&
  (value.imageProviderId === "openai" ? value.credentialProfileId === "openai" : compatibleProfile.test(value.credentialProfileId)) &&
  knownImageProvider(value.imageProviderId) && typeof value.imageModelId === "string" &&
  !!value.imageModelId.trim() && [...value.imageModelId].length <= 512 &&
  !/[\u0000-\u001f\u007f-\u009f]/u.test(value.imageModelId);
const object = (value, keys) => value !== null && typeof value === "object" &&
  !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const failure = () => { throw new Error("MIRA_ROLE_STATE_INVALID"); };
const freeze = (bindings, revision, scoped) => Object.freeze({
  v: 1,
  ...(scoped ? {scoped:Object.freeze(scoped)} : {}),
  revision,
  bindings: Object.freeze({
    "image-understanding": bindings["image-understanding"] === null ? null : Object.freeze({ ...bindings["image-understanding"] }),
    "transcription-asr": bindings["transcription-asr"] === null ? null : Object.freeze({ ...bindings["transcription-asr"] }),
    "image-generation": bindings["image-generation"] === null ? null : Object.freeze({ ...bindings["image-generation"] }),
  }),
});

export function parseRoleState(bytes) {
  if (!Buffer.isBuffer(bytes) && typeof bytes !== "string") failure();
  if (Buffer.byteLength(bytes) > 1024 * 1024) failure();
  let value;
  // Malformed UTF-8 must fail closed, never be silently rewritten as U+FFFD
  // replacement characters: the durable bytes stay corrupt and role mutation
  // becomes unavailable.
  try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(bytes))); } catch { failure(); }
  const extra = Object.hasOwn(value ?? {}, "scoped");
  if (!object(value, ["v", "revision", "bindings", ...(extra ? ["scoped"] : [])]) || value.v !== 1 ||
      !Number.isSafeInteger(value.revision) || value.revision < 0 ||
      !object(value.bindings, ["image-understanding", "transcription-asr", "image-generation"])) failure();
  const bindings = value.bindings;
  if (
    !(bindings["image-understanding"] === null || connected(bindings["image-understanding"]) || local(bindings["image-understanding"], "image-model", "image-projector")) ||
    !(bindings["transcription-asr"] === null || connectedAsr(bindings["transcription-asr"]) || local(bindings["transcription-asr"], "asr-model", "asr-projector")) ||
    !(bindings["image-generation"] === null || imageGeneration(bindings["image-generation"]))
  ) failure();
  if (extra) {
    const plain = v => v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype;
    if (!plain(value.scoped)) failure();
    for (const [id,row] of Object.entries(value.scoped)) {
      if ((id !== "local" && decodeTargetIdentity(id)?.k !== "l") || !plain(row)) failure();
      for (const [role,b] of Object.entries(row)) {
        if (b === null && id !== "local" && ["image-understanding","image-generation","transcription-asr"].includes(role)) continue;
        if (role === "image-generation" ? !imageGeneration(b) :
          connected(b)?.k !== "h" || !(role === "image-understanding" || role === "transcription-asr" && connectedAsr(b))) failure();
        Object.freeze(b);
      }
      Object.freeze(row);
    }
  }
  return freeze(bindings, value.revision, value.scoped);
}

export function roleStateBytes(state) {
  const parsed = parseRoleState(Buffer.from(JSON.stringify(state)));
  return Buffer.from(JSON.stringify(parsed) + "\n", "utf8");
}

export const emptyRoleState = () => freeze({
  "image-understanding": null,
  "transcription-asr": null,
  "image-generation": null,
}, 0);

// Local suggestions are fallback preferences, not explicit Advanced bindings.
export function preferredHelpers(state, identity) {
  if (!state.scoped || decodeTargetIdentity(identity)?.k !== "l") return {};
  return {...state.scoped.local, ...state.scoped[identity]};
}

export function saveRoleChoices(before, saved, body, grouped, renewal) {
  const id = body.modelIdentity, scoped = {...before.scoped}, bindings = {...before.bindings};
  const local = decodeTargetIdentity(id)?.k === "l";
  for (const [role,binding] of Object.entries(saved)) {
    const prior = local && (scoped[id]?.[role] ? id : scoped.local?.[role] ? "local" : null);
    const target = grouped && local && (renewal ? !bindings[role] && prior : body.onlyHere ? id : "local");
    if (target) scoped[target] = {...scoped[target],[role]:binding};
    else bindings[role] = binding;
    // Local disconnect masks a shared fallback for this model only.
    // A later shared choice from that model clears its override.
    if (!grouped && !binding && local && scoped.local?.[role]) {
      scoped[id] = {...scoped[id],[role]:null};
      continue;
    }
    if (!grouped && !binding || target === "local" && !renewal) for (const scope of id ? [id] : Object.keys(scoped)) {
      if (!Object.hasOwn(scoped[scope] ?? {},role)) continue;
      const row = {...scoped[scope]};
      delete row[role];
      if (Object.keys(row).length) scoped[scope] = row;
      else delete scoped[scope];
    }
  }
  return parseRoleState(roleStateBytes({v:1,revision:before.revision+1,bindings,
    ...(Object.keys(scoped).length ? {scoped} : {})}));
}
