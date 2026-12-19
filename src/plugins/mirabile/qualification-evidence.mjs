import { createHash } from "node:crypto";

const MiB = 1024 ** 2;
const fail = code => { throw new Error(code); };
const plain = value => value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, keys) => plain(value) && Object.keys(value).join(",") === keys.join(",");
const hex64 = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => natural(value) && value > 0;
const canonical = value => JSON.stringify(value);
const shaBytes = bytes => createHash("sha256").update(bytes).digest("hex");
const freeze = value => Object.freeze(value);
const text = value => typeof value === "string" && value !== "";

function bounded(value, level = 0) {
  if (level > 64) fail("depth_invalid");
  if (value === null || ["string", "boolean"].includes(typeof value) || (typeof value === "number" && Number.isFinite(value))) return;
  if (!value || typeof value !== "object") fail("shape_invalid");
  for (const child of Array.isArray(value) ? value : Object.values(value)) bounded(child, level + 1);
}

function readEvidence(evidence) {
  const shapeValid = plain(evidence) && Object.keys(evidence).sort().join(",") === "blobs,scopeBytes" && evidence.scopeBytes instanceof Uint8Array && Array.isArray(evidence.blobs) && evidence.blobs.length <= 256;
  if (!shapeValid) fail("evidence_invalid");
  const scopeBytes = Buffer.from(evidence.scopeBytes);
  let total = scopeBytes.byteLength;
  if (total > 16 * MiB) fail("evidence_limit");
  let scope; try { scope = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(scopeBytes)); bounded(scope); } catch { fail("scope_invalid"); }
  const blobs = new Map();
  for (const blob of evidence.blobs) {
    const blobValid = plain(blob) && Object.keys(blob).sort().join(",") === "bytes,sha256" && hex64(blob.sha256) && blob.bytes instanceof Uint8Array;
    if (!blobValid) fail("evidence_invalid");
    const bytes = Buffer.from(blob.bytes);
    total += bytes.byteLength;
    if (bytes.byteLength > 16 * MiB || total > 64 * MiB || blobs.has(blob.sha256) || shaBytes(bytes) !== blob.sha256) fail("evidence_invalid");
    blobs.set(blob.sha256, bytes);
  }
  return freeze({ scope: freeze(scope), scopeSha256: shaBytes(scopeBytes), resolve(sha) { if (!hex64(sha) || !blobs.has(sha)) fail("evidence_reference"); return blobs.get(sha); } });
}

function parseCore(bytes) {
  let decoded; try { decoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch { fail("core_invalid"); }
  if (decoded.includes("\0") || decoded.includes("\r") || !decoded.endsWith("\n")) fail("core_invalid");
  const match = /^Host (0|[1-9][0-9]*) (0|[1-9][0-9]*) (0|[1-9][0-9]*) \n$/.exec(decoded);
  if (!match) fail("core_invalid");
  const values = match.slice(1, 4).map(Number);
  if (!values.every(natural) || !positive(values[0] + values[1] + values[2]) || (values[0] + values[1] + values[2] + 3) * MiB > Number.MAX_SAFE_INTEGER) fail("core_invalid");
  return (values[0] + values[1] + values[2] + 3) * MiB;
}

function readJson(resolve, sha) { try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(resolve(sha))); } catch { fail("feature_invalid"); } }

function settlementFor(resolve, sha, naturalSettlement) {
  let value; try { value = readJson(resolve, sha); bounded(value); } catch { return false; }
  if (!exact(value, ["v", "completion", "supervisorClosed", "groupClean"]) || value.v !== 1 || value.supervisorClosed !== true || value.groupClean !== true) return false;
  const completion = value.completion;
  if (!exact(completion, ["v", "event", "exitCode", "signal", "stopped"]) || completion.v !== 1 || completion.event !== "auxiliary-settled" || typeof completion.stopped !== "boolean") return false;
  const exitOrSignal = (completion.exitCode === null) !== (completion.signal === null) && (completion.exitCode === null || natural(completion.exitCode)) && (completion.signal === null || natural(completion.signal));
  return exitOrSignal && (!naturalSettlement || (completion.exitCode === 0 && completion.signal === null && completion.stopped === false));
}

function requestForConversion(resolve, sha) {
  let value; try { value = readJson(resolve, sha); bounded(value); } catch { return false; }
  return exact(value, ["v", "event", "exitCode", "signal", "stopped"]) && value.v === 1 && value.event === "auxiliary-settled" && value.exitCode === 0 && value.signal === null && value.stopped === false;
}

function normalizeWords(value) { return value.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean); }
function editDistance(left, right) {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let index = 1; index <= left.length; index += 1) { const current = [index]; for (let offset = 1; offset <= right.length; offset += 1) current[offset] = Math.min(previous[offset] + 1, current[offset - 1] + 1, previous[offset - 1] + (left[index - 1] === right[offset - 1] ? 0 : 1)); previous = current; }
  return previous[right.length];
}

function parseWav(bytes, variant, scope) {
  if (!bytes || bytes.byteLength < 44 || bytes.byteLength > scope.limits.wavBytes || bytes.byteLength !== variant.normalized.fileBytes) fail("wav_invalid");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = offset => String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
  if (tag(0) !== "RIFF" || view.getUint32(4, true) !== bytes.byteLength - 8 || tag(8) !== "WAVE") fail("wav_invalid");
  let offset = 12, format = null, data = null, dataBytes = null;
  while (offset + 8 <= bytes.byteLength) {
    const size = view.getUint32(offset + 4, true);
    if (offset + 8 + size > bytes.byteLength) fail("wav_invalid");
    if (tag(offset) === "fmt ") { if (format) fail("wav_invalid"); format = offset + 8; }
    else if (tag(offset) === "data") { if (data) fail("wav_invalid"); data = { size }; dataBytes = bytes.subarray(offset + 8, offset + 8 + size); }
    offset += 8 + size + (size % 2 ? 1 : 0);
  }
  if (offset !== bytes.byteLength || format === null || data === null || format + 16 > bytes.byteLength) fail("wav_invalid");
  const bits = scope.audio.decodedBits / 8, { decodedChannels: channels, decodedSampleRate: rate } = scope.audio;
  const formatMatches = view.getUint16(format, true) === 1 && view.getUint16(format + 2, true) === channels && view.getUint32(format + 4, true) === rate && view.getUint32(format + 8, true) === rate * channels * bits && view.getUint16(format + 12, true) === channels * bits && view.getUint16(format + 14, true) === scope.audio.decodedBits;
  if (!formatMatches) fail("wav_invalid");
  if (data.size % 2 || data.size / 2 !== variant.normalized.frames || variant.normalized.frames / rate > scope.limits.recordingSeconds) fail("wav_invalid");
  if (variant.normalized.pcmSha256 && shaBytes(dataBytes) !== variant.normalized.pcmSha256) fail("wav_invalid");
}

const finiteNumber = item => typeof item === "number" && Number.isFinite(item);
const embeddingVectorValid = vector => Array.isArray(vector) && vector.length === 384 && vector.every(finiteNumber) && vector.some(item => item !== 0);
const embeddingFeatureValid = feature => exact(feature, ["class", "vectors"]) && feature.class === "embedding" && Array.isArray(feature.vectors) && feature.vectors.length === 16 && feature.vectors.every(embeddingVectorValid);
const embeddingReceiptValid = (receipt, feature) => exact(receipt, ["object", "data", "model", "usage"]) && receipt.object === "list" && text(receipt.model) &&
  exact(receipt.usage, ["prompt_tokens", "total_tokens"]) && natural(receipt.usage.prompt_tokens) && natural(receipt.usage.total_tokens) &&
  Array.isArray(receipt.data) && receipt.data.length === 16 &&
  receipt.data.every((entry, index) => exact(entry, ["index", "embedding", "object"]) && entry.index === index && entry.object === "embedding" && canonical(entry.embedding) === canonical(feature.vectors[index]));

const textPartValid = part => exact(part, ["type", "text"]) && part.type === "text" && typeof part.text === "string";
const imageFeatureValid = feature => exact(feature, ["class", "text", "stopReason"]) && feature.class === "image" && text(feature.text) && feature.stopReason === "stop";
const imageReceiptValid = (receipt, feature) => exact(receipt, ["role", "content", "stopReason", "model", "provider", "api"]) && receipt.role === "assistant" && receipt.stopReason === "stop" &&
  text(receipt.model) && text(receipt.provider) && text(receipt.api) &&
  Array.isArray(receipt.content) && receipt.content.length > 0 && receipt.content.every(textPartValid) && receipt.content.map(part => part.text).join("\n") === feature.text;
const containsPhrase = (tokens, wanted) => { for (let index = 0; index + wanted.length <= tokens.length; index += 1) if (wanted.every((word, offset) => tokens[index + offset] === word)) return true; return false; };

const asrFeatureValid = (feature, row, scope) => exact(feature, ["class", "responseSha256", "referenceSha256"]) && feature.class === "asr" && feature.responseSha256 === row.requestReceiptSha256 && feature.referenceSha256 === scope.files["speech-reference.txt"].sha256;
const asrUsageValid = usage => exact(usage, ["type", "input_tokens", "output_tokens", "total_tokens", "input_tokens_details"]) && usage.type === "tokens" && natural(usage.input_tokens) && natural(usage.output_tokens) && usage.total_tokens === usage.input_tokens + usage.output_tokens && exact(usage.input_tokens_details, ["cached_tokens"]) && natural(usage.input_tokens_details.cached_tokens);
const asrResponseValid = response => exact(response, ["type", "text", "usage"]) && response.type === "transcript.text.done" && text(response.text) && asrUsageValid(response.usage);

function embeddingOutcome(feature, row, resolve, outcome) {
  if (!embeddingFeatureValid(feature)) fail("feature_invalid");
  const receipt = readJson(resolve, row.requestReceiptSha256); bounded(receipt);
  if (!embeddingReceiptValid(receipt, feature)) fail("feature_invalid");
  outcome.usable = true; outcome.correctDimensionsOrMedia = true;
}

function imageOutcome(feature, row, scope, resolve, outcome) {
  if (!imageFeatureValid(feature)) fail("feature_invalid");
  const receipt = readJson(resolve, row.requestReceiptSha256); bounded(receipt);
  if (!imageReceiptValid(receipt, feature)) fail("feature_invalid");
  const tokens = normalizeWords(feature.text);
  outcome.usable = scope.image.requiredPhrases.every(phrase => containsPhrase(tokens, normalizeWords(phrase)));
  outcome.correctDimensionsOrMedia = true;
}

function conversionOutcome(feature, scope, resolve, outcome) {
  if (!exact(feature, ["class", "variants"]) || feature.class !== "audio-conversion" || !Array.isArray(feature.variants) || feature.variants.length !== 2) fail("feature_invalid");
  for (const [index, entry] of feature.variants.entries()) {
    const variant = scope.audio.conversionVariants[index];
    if (!exact(entry, ["variantId", "inputSha256", "wavSha256"]) || entry.variantId !== variant.id || entry.inputSha256 !== variant.inputSha256 || entry.wavSha256 !== variant.normalized.fileSha256) fail("feature_invalid");
    resolve(entry.inputSha256);
    parseWav(resolve(entry.wavSha256), variant, scope);
  }
  outcome.usable = true; outcome.correctDimensionsOrMedia = true;
}

function asrOutcome(feature, row, scope, resolve, outcome) {
  if (!asrFeatureValid(feature, row, scope)) fail("feature_invalid");
  const reference = normalizeWords(new TextDecoder("utf-8", { fatal: true }).decode(resolve(feature.referenceSha256)));
  if (!reference.length) fail("feature_invalid");
  const response = readJson(resolve, feature.responseSha256); bounded(response);
  if (!asrResponseValid(response)) fail("feature_invalid");
  const tokens = normalizeWords(response.text), tail = tokens.slice(-30);
  let position = 0;
  outcome.usable = editDistance(reference, tokens) / reference.length <= scope.audio.maximumWordErrorRate && scope.audio.requiredEndWords.every(word => { position = tail.indexOf(word, position); return position >= 0 && ++position; });
  outcome.correctDimensionsOrMedia = true;
}

function featureFor(cls, row, link, scope, resolve, outcome) {
  const feature = readJson(resolve, link.featureSha256); bounded(feature);
  if (cls === "embedding") embeddingOutcome(feature, row, resolve, outcome);
  if (cls === "image") imageOutcome(feature, row, scope, resolve, outcome);
  if (cls === "audio-conversion") conversionOutcome(feature, scope, resolve, outcome);
  if (cls === "asr") asrOutcome(feature, row, scope, resolve, outcome);
}

export { bounded, readEvidence, parseCore, settlementFor, requestForConversion, featureFor };
