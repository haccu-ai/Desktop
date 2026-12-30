import { decodeTargetIdentity } from "../../lib/model-target-identity.mjs";
import { automaticGeneration } from "./connected-models.mjs";
import { reviews, helperCandidates } from "./helper-candidates.mjs";

const ACC_STATUS = { automatic_requested: "ready", provider_managed: "unavailable", engaged: "ready", applying: "busy", pending: "busy", disabled: "unassigned", unconfigured: "unavailable", unavailable: "unavailable", failed: "unavailable", target_only_fallback: "unavailable" };
const publicOption = (option) => Object.freeze({ id: option.id, label: option.label, downloadBytes: option.downloadBytes });

export function roleRows({modelIdentity, captured, projection, primary, accel, busy, items, generation,
localRow, LOCAL_ROLES}) {
  const result = [], groups = new Map(), available = new Map();
  const menu = (id,choices) => {
    const ranked = helperCandidates(projection,id,choices);
    const ids = new Set(ranked.map(option=>option.id));
    return [...ranked,...choices.filter(option=>!ids.has(option.id))].map(publicOption);
  };
  const offer = (id, choices) => {
    if (busy || !primary?.identity) return;
    const options = helperCandidates(projection, id, choices);
    if (options.length) groups.set(id,options);
  };
  const primaryLabel = items.find(item => item.identity === primary?.identity)?.metadata.name || primary?.label;
  result.push(Object.freeze({ id: "primary-conversation", label: "Primary Conversation", binding: null, selectedOptionId: null,
    status: primary ? "ready" : "unavailable", reason: primary ? null : "target_unsupported", options: Object.freeze([]),
    primary: Object.freeze({ local:decodeTargetIdentity(primary?.identity)?.k === "l", identity: primary?.identity ?? null, label: primaryLabel ?? null }) }));
  for (const [roleId, meta] of Object.entries(LOCAL_ROLES)) {
    const row = localRow(captured, roleId, primary, busy, items);
    available.set(roleId,row.choices);
    if (!row.binding && !row.effectivePath) offer(roleId,row.choices);
    result.push(Object.freeze({ id: roleId, label: meta.label, automaticLabel: row.automaticLabel, binding: row.binding, selectedOptionId: row.selectedOptionId,
      status: row.status, reason: row.reason,
      options: Object.freeze([Object.freeze({ id: "unassigned", label: "Not configured", downloadBytes: 0 }), ...menu(roleId,row.choices), publicOption(row.option)]),
      effectivePath: row.effectivePath }));
  }
  const { eligible, options } = generation;
  const automatic = automaticGeneration(primary, options);
  const saved = captured.bindings["image-generation"];
  const genBinding = saved || automatic?.binding;
  if (!genBinding) offer("image-generation",options);
  const genProfile = genBinding ? eligible.find((profile) => profile.id === genBinding.credentialProfileId) : undefined;
  const genOption = genBinding ? options.find((option) => option.binding.credentialProfileId === genBinding.credentialProfileId &&
    option.binding.account === genBinding.account && option.binding.imageProviderId === genBinding.imageProviderId && option.binding.imageModelId === genBinding.imageModelId) : undefined;
  let genStatus, genReason;
  if (busy && genBinding) { genStatus = "busy"; genReason = "resource_busy"; }
  else if (!genBinding) { genStatus = "unassigned"; genReason = null; }
  else if (!genProfile || genProfile.available === false) { genStatus = "unavailable"; genReason = "provider_unavailable"; }
  else if (!genOption) { genStatus = "unavailable"; genReason = "target_unsupported"; }
  else { genStatus = "ready"; genReason = null; }
  result.push(Object.freeze({ id: "image-generation", label: "Image Generation", binding: saved, automaticLabel: automatic?.label,
    selectedOptionId: saved ? (genOption?.id ?? null) : "unassigned", status: genStatus, reason: genReason,
    options: Object.freeze([Object.freeze({ id: "unassigned", label: "Not configured", downloadBytes: 0 }), ...menu("image-generation",options)]) }));
  result.push(Object.freeze({ id: "speculative-acceleration", label: "Draft / Speculative Acceleration", binding: null, selectedOptionId: null,
    status: ACC_STATUS[accel.state] ?? "unavailable", reason: accel.reason,
    options: Object.freeze([]), acceleration: accel }));
  const pathCapability = (row) => ({ state: row.effectivePath ? "supported" : row.binding ? "setup" : primary?.kind === "local" ? "unsupported" : "unknown", path: row.effectivePath ?? null });
  result[0] = Object.freeze({ ...result[0], capabilities: Object.freeze([
    Object.freeze({ id: "text", state: primary ? "supported" : "setup", path: primary ? "primary" : null }),
    Object.freeze({ id: "image", ...pathCapability(result[1]) }),
    Object.freeze({ id: "transcription", ...pathCapability(result[2]) }),
    Object.freeze({ id: "generation", state: genStatus === "ready" ? "supported" : genBinding ? "setup" : "optional", path: genStatus === "ready" ? "provider" : null }),
  ]) });
  available.set("image-generation",options);
  const pending = busy || !primary?.identity ? [] : reviews(primary,projection,captured,groups,available);
  const [proposal,...additionalProposals] = pending.map(item=>item.proposal);
  const dto = Object.freeze({ version: 1, revision: captured.revision, rows: Object.freeze(result), ...(proposal ? {proposal} : {}),
    ...(additionalProposals.length ? {additionalProposals} : {}) });
  if (result.some((row) => row.options.length > 4096) || Buffer.byteLength(JSON.stringify(dto)) > 4 * 1024 * 1024) throw new Error("MIRA_ROLE_RESPONSE_TOO_LARGE");
  return {dto,reviews:pending};
};
