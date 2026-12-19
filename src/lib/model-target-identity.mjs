const fatal = new TextDecoder("utf-8", { fatal: true });
const encode = new TextEncoder();
const b64url = (bytes) => Buffer.from(bytes).toString("base64url");
const fail = (code, status) => Object.assign(new Error(code), { code, status });
export const validTargetPart = (value) => typeof value === "string" && value.length > 0
  && value === value.normalize("NFKC").trim() && [...value].length <= 256
  && !value.includes("\0");

// Exact A1 isCanonicalQualifiedIdentity acceptance set, Buffer-encoded.
export function decodeTargetIdentity(identity) {
  if (typeof identity !== "string" || identity.length > 1024 || !identity.startsWith("mt1.")) return null;
  const payload = identity.slice(4);
  if (!/^[A-Za-z0-9_-]+$/.test(payload) || payload.length % 4 === 1) return null;
  try {
    const record = JSON.parse(fatal.decode(Buffer.from(payload, "base64url")));
    const hosted = record && typeof record === "object" && !Array.isArray(record)
      && Object.keys(record).join(",") === "v,k,p,m" && record.v === 1 && record.k === "h"
      && validTargetPart(record.p) && validTargetPart(record.m);
    const local = record && typeof record === "object" && !Array.isArray(record)
      && Object.keys(record).join(",") === "v,k,d" && record.v === 1 && record.k === "l"
      && /^[0-9a-f]{64}$/.test(record.d);
    if (!hosted && !local) return null;
    const canonical = hosted
      ? { v: 1, k: "h", p: record.p, m: record.m }
      : { v: 1, k: "l", d: record.d };
    return b64url(encode.encode(JSON.stringify(canonical))) === payload ? Object.freeze(canonical) : null;
  } catch { return null; }
}

export function encodeHostedIdentity(profileId, modelId) {
  if (!validTargetPart(profileId) || !validTargetPart(modelId)) throw fail("MIRA_TARGET_IDENTITY_INVALID", 400);
  const identity = `mt1.${b64url(encode.encode(JSON.stringify({ v: 1, k: "h", p: profileId, m: modelId })))}`;
  const decoded = decodeTargetIdentity(identity);
  if (!decoded || decoded.p !== profileId || decoded.m !== modelId) throw fail("MIRA_TARGET_IDENTITY_INVALID", 400);
  return identity;
}
