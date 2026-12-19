import { createHash } from "node:crypto";
import { decodeTargetIdentity } from "../../lib/model-target-identity.mjs";

function connectedChoice(identity, label) {
  const binding = { kind: "connected", identity };
  return { id: createHash("sha256").update(JSON.stringify(binding)).digest("hex"), binding, label, downloadBytes: 0 };
}

export function connectedChoices(items, roleId) {
  return items.filter(({metadata, audio}) => roleId === "image-understanding"
    ? metadata.input?.includes("image") : roleId === "transcription-asr" && audio)
    .map(({identity, metadata}) => connectedChoice(identity, [metadata.connectionName, metadata.name].filter(Boolean).join(" — ")));
}

export function automaticGeneration(primary, options) {
  const target = decodeTargetIdentity(primary?.identity);
  return options.find(({binding}) => target?.p === binding.credentialProfileId && target.m === binding.imageModelId);
}
