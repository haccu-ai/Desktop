import { createHash } from "node:crypto";
import { decodeTargetIdentity, encodeHostedIdentity } from "../../lib/model-target-identity.mjs";

function connectedChoice(identity, label, account) {
  const binding = { kind: "connected", identity, ...(account ? {account} : {}) };
  return { id: createHash("sha256").update(JSON.stringify(binding)).digest("hex"), binding, label, downloadBytes: 0 };
}

export function connectedChoices(items, roleId) {
  return items.filter(({metadata, audio}) => roleId === "image-understanding"
    ? metadata.input?.includes("image") : roleId === "transcription-asr" && audio)
    .map(({identity, metadata, account}) => connectedChoice(identity, [metadata.connectionName, metadata.name].filter(Boolean).join(" — "),account));
}

export function automaticGeneration(primary, options) {
  const target = decodeTargetIdentity(primary?.identity);
  return options.find(({binding}) => target?.p === binding.credentialProfileId && target.m === binding.imageModelId);
}

// Only the live selection owner projects a local chat target. An installable
// auxiliary is never an automatic choice. A remote model must be the primary
// or have an explicit binding, even when its address is on the LAN.
export function automaticInput(choices, roleId, primary) {
  if (!primary?.identity) return;
  const same = choices.find(option => option.binding.identity === primary.identity);
  if (same || (roleId === "image-understanding" && primary.imageCapable)) return same;
  return choices.find(option => decodeTargetIdentity(option.binding.identity)?.k === "l");
}

export function targetsPrimary(binding,primary) {
  return binding?.kind === "connected" && binding.identity === primary?.identity && binding.account === primary.account;
}

export function inputRow({roleId, primary, busy, items, binding, verified, option}) {
  const choices = connectedChoices(items, roleId);
  const auto = automaticInput(choices, roleId, primary);
  const native = Boolean(auto && auto.binding.identity === primary?.identity ||
    roleId === "image-understanding" && primary?.imageCapable);
  const automaticLabel = auto?.label || (native ? primary.label : undefined);
  const selected = binding ?? auto?.binding;
  const primaryPath = native && (!binding || targetsPrimary(binding,primary));
  const override = choices.find(item => item.binding.identity === selected?.identity && item.binding.account === selected?.account);
  const available = selected?.kind === "connected" ? !!override : verified;
  const effectivePath = !primary ? null : primaryPath ? "primary" : selected && available ? "specialist" : null;
  const selectedOptionId = !binding ? "unassigned" : binding.kind === "connected" ? override?.id ?? null
    : option && binding.modelAssetId === option.binding.modelAssetId && binding.projectorAssetId === option.binding.projectorAssetId ? option.id : null;
  const result = {binding, effectivePath, option, choices, automaticLabel, selectedOptionId};
  if (!primary) return {...result, status:binding ? "unavailable" : "unassigned", reason:"target_unsupported"};
  if (!primaryPath && busy && selected) return {...result, status:"busy", reason:"resource_busy"};
  if (effectivePath) return {...result, status:"ready", reason:null};
  if (!binding) return {...result, status:"unassigned", reason:null};
  return {...result, status:"unavailable", reason:binding.kind === "connected" ? "target_unsupported" : "dependency_missing"};
}

// Speech-only endpoints need no chat token limits. Keep them out of the chat
// target list while retaining the same canonical identity and destination.
export function mediaInputs(items,inventory) {
  const names=new Map(inventory.fixed?.map(row=>[row.id,row.name]));
  const rows=items.map(item=>{
    const connectionName=names.get(item.metadata.provider);
    return connectionName ? {...item,metadata:{...item.metadata,connectionName}} : item;
  }), seen=new Set(items.map(row=>row.identity));
  for(const profile of [...inventory.fixed ?? [],...inventory.compatible ?? []]) {
    if(!profile.available || !profile.auth?.configured) continue;
    for(const model of profile.models ?? []) {
      if(!model.transcription) continue;
      let identity;
      try {identity=encodeHostedIdentity(profile.id,model.id);} catch {continue;}
      if(seen.has(identity)) continue;
      seen.add(identity);
      rows.push({identity,account:profile.account,audio:true,metadata:{name:model.name ?? model.id,connectionName:profile.name,
        provider:profile.id, input:[]}});
    }
  }
  return rows;
}
