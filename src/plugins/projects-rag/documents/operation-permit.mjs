import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const ID = /^[0-9a-f]{32}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const TOOL = /^documents_[a-z][a-z0-9_]{0,95}$/;
const NS = /^(0|[1-9][0-9]{0,29})$/;
const FIELDS = ['v','launcherEpoch','operationId','invocationId','toolName',
  'argumentsSha256','inputManifestSha256','expiresAt','effectClass'];
export class DocumentScopeError extends Error {
  constructor(code) { super(code); this.name = 'DocumentScopeError'; this.code = code; }
}
const fail = code => { throw new DocumentScopeError(code); };
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);
const plain = value => value !== null && typeof value === 'object' &&
  !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, fields) => plain(value) &&
  Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));

// Bare registrations stay on the MCP service; llama adds its server ID prefix.
const registeredNames = new Set(['list_documents', 'read_document', 'ocr_document',
  'write_document', 'replace_in_document', 'create_word_document', 'create_spreadsheet',
  'create_presentation', 'create_pdf', 'create_flowchart', 'create_svg_diagram']);
export function publicDocumentToolName(registeredBareName) {
  if (!registeredNames.has(registeredBareName)) fail('DOCUMENT_SCOPE_TOOL_INVALID');
  return `documents_${registeredBareName}`;
}

// Same JSON canonicalization at gateway and service; parsed JSON input only.
export function canonicalJson(value, maximumBytes = 1024 * 1024) {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1) fail('DOCUMENT_SCOPE_INVALID');
  const pieces = []; let bytes = 0;
  const append = token => {
    bytes += Buffer.byteLength(token);
    if (bytes > maximumBytes) fail('DOCUMENT_SCOPE_TOO_LARGE');
    pieces.push(token);
  };
  function visit(item, depth) {
    if (item === null || typeof item === 'boolean' || typeof item === 'string') {
      append(JSON.stringify(item)); return;
    }
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) fail('DOCUMENT_SCOPE_INVALID');
      append(JSON.stringify(item)); return;
    }
    if (depth >= 64) fail('DOCUMENT_SCOPE_TOO_DEEP');
    if (Array.isArray(item)) {
      append('[');
      for (let i = 0; i < item.length; i++) {
        if (!Object.hasOwn(item, i)) fail('DOCUMENT_SCOPE_INVALID');
        if (i) append(','); visit(item[i], depth + 1);
      }
      append(']'); return;
    }
    if (!plain(item)) fail('DOCUMENT_SCOPE_INVALID');
    append('{');
    Object.keys(item).sort().forEach((key, index) => {
      if (index) append(','); append(JSON.stringify(key)); append(':'); visit(item[key], depth + 1);
    });
    append('}');
  }
  visit(value, 0);
  return pieces.join('');
}
const hash = text => createHash('sha256').update(text).digest('hex');
export function ordinaryArgumentsDigest(args) {
  if (!plain(args) || Object.hasOwn(args, '__mira_operation_scope')) fail('DOCUMENT_SCOPE_RESERVED_ARGUMENT');
  return hash(canonicalJson(args));
}
export function manifestDigest(manifest) { return hash(canonicalJson(manifest, 32 * 1024 * 1024)); }
function validatePayload(p) {
  if (!exact(p, FIELDS) || p.v !== 1 || !matches(ID,p.launcherEpoch) ||
      !matches(ID,p.operationId) || !matches(ID,p.invocationId) || !matches(TOOL,p.toolName) ||
      !matches(DIGEST,p.argumentsSha256) || !matches(DIGEST,p.inputManifestSha256) ||
      !matches(NS,p.expiresAt) || !['tool-call','user-file-action'].includes(p.effectClass)) {
    fail('DOCUMENT_SCOPE_INVALID');
  }
}
function secretBytes(secret) {
  if (!Buffer.isBuffer(secret) || secret.length !== 32) fail('DOCUMENT_SCOPE_SECRET_INVALID');
  return Buffer.from(secret);
}
function payloadBytes(payload) {
  validatePayload(payload);
  return Buffer.from(JSON.stringify(Object.fromEntries(FIELDS.map(key => [key, payload[key]]))));
}
function decode64(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]+$/.test(text)) fail('DOCUMENT_SCOPE_INVALID');
  const bytes = Buffer.from(text, 'base64url');
  if (bytes.toString('base64url') !== text) fail('DOCUMENT_SCOPE_INVALID');
  return bytes;
}
function nowNs(clock) {
  const now = clock();
  if (typeof now !== 'bigint' || now < 0n) fail('DOCUMENT_SCOPE_CLOCK_INVALID');
  return now;
}
export function mintPermit({secret, payload, clock = process.hrtime.bigint}) {
  const bytes = payloadBytes(payload), key = secretBytes(secret);
  if (BigInt(payload.expiresAt) <= nowNs(clock)) fail('DOCUMENT_SCOPE_EXPIRED');
  const signature = createHmac('sha256', key).update(bytes).digest('base64url');
  key.fill(0);
  const permit = `${bytes.toString('base64url')}.${signature}`;
  if (Buffer.byteLength(permit) > 2048) fail('DOCUMENT_SCOPE_TOO_LARGE');
  return permit;
}

// Signed validation and currentness only.  Replay identity is owned by the
// durable replay-claims tombstone (replay-claims.mjs); this ledger keeps no
// entries, no capacity map and no prune.
export function createPermitLedger({secret, launcherEpoch, clock = process.hrtime.bigint}) {
  if (!matches(ID,launcherEpoch)) fail('DOCUMENT_SCOPE_INVALID');
  const key = secretBytes(secret); let retired = false;
  function inspect(permit) {
    if (retired) fail('DOCUMENT_SCOPE_RETIRED');
    if (typeof permit !== 'string' || Buffer.byteLength(permit) > 2048) fail('DOCUMENT_SCOPE_INVALID');
    const parts = permit.split('.');
    if (parts.length !== 2) fail('DOCUMENT_SCOPE_INVALID');
    const bytes = decode64(parts[0]), signature = decode64(parts[1]);
    const expected = createHmac('sha256', key).update(bytes).digest();
    if (signature.length !== expected.length || !timingSafeEqual(signature,expected)) fail('DOCUMENT_SCOPE_SIGNATURE_INVALID');
    let payload;
    try { payload = JSON.parse(bytes.toString('utf8')); } catch { fail('DOCUMENT_SCOPE_INVALID'); }
    if (!payloadBytes(payload).equals(bytes)) fail('DOCUMENT_SCOPE_NONCANONICAL');
    const now = nowNs(clock), expires = BigInt(payload.expiresAt);
    if (payload.launcherEpoch !== launcherEpoch) fail('DOCUMENT_SCOPE_EPOCH_MISMATCH');
    if (expires <= now) fail('DOCUMENT_SCOPE_EXPIRED');
    return Object.freeze(payload);
  }
  // Non-replay validity lease: binding validation plus assertLive currentness.
  // The durable exactly-once boundary is the replay-claims admission, never
  // this lease; repeated consumption of one current permit is valid here.
  function consume({permit, toolName, ordinaryArguments, inputManifestSha256}) {
    const payload = inspect(permit), now = nowNs(clock), expires = BigInt(payload.expiresAt);
    if (expires <= now) fail('DOCUMENT_SCOPE_EXPIRED');
    if (!matches(DIGEST,inputManifestSha256) || payload.toolName !== toolName ||
        payload.argumentsSha256 !== ordinaryArgumentsDigest(ordinaryArguments) ||
        payload.inputManifestSha256 !== inputManifestSha256) fail('DOCUMENT_SCOPE_BINDING_MISMATCH');
    let settled = false;
    return Object.freeze({ payload: Object.freeze(payload),
      assertLive() {
        if (retired) fail('DOCUMENT_SCOPE_RETIRED');
        if (settled) fail('DOCUMENT_SCOPE_SETTLED');
        if (nowNs(clock) >= expires) fail('DOCUMENT_SCOPE_EXPIRED');
      },
      settle() {
        if (settled) return;
        settled = true;
      },
    });
  }
  return Object.freeze({ inspect, consume,
    retire() { retired = true; key.fill(0); },
  });
}
