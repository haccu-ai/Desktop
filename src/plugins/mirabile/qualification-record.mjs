import { createHash } from "node:crypto";
import { bounded, readEvidence, parseCore, settlementFor, requestForConversion, featureFor } from "./qualification-evidence.mjs";

const MiB = 1024 ** 2, GiB = 1024 ** 3;
const fail = code => { throw new Error(code); };
const plain = value => value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, keys) => plain(value) && Object.keys(value).join(",") === keys.join(",");
const hex64 = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const commit40 = value => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => natural(value) && value > 0;
const canonical = value => JSON.stringify(value);
const hash = value => createHash("sha256").update(canonical(value)).digest("hex");
const ceilMiB = value => { if (!natural(value)) fail("arithmetic_invalid"); const result = Math.ceil(value / MiB) * MiB; if (!Number.isSafeInteger(result)) fail("arithmetic_invalid"); return result; };
const freeze = value => Object.freeze(value);
const deepFreeze = value => { if (value && typeof value === "object") { for (const child of Array.isArray(value) ? value : Object.values(value)) deepFreeze(child); Object.freeze(value); } return value; };
const CLASSES = freeze(["embedding", "image", "audio-conversion", "asr"]);
const BACKEND = { embedding: "llama-cpu", image: "llama-cpu", asr: "llama-cpu", "audio-conversion": "ffmpeg-cpu" };
const RULE = { embedding: "qualified-whole-child-v1", image: "core-plus-qualified-residual-v1", asr: "core-plus-qualified-residual-v1", "audio-conversion": "qualified-whole-child-v1" };
const GENERATED = freeze(["src/plugins/projects-rag/qualifications/embedding-cpu.json", "src/plugins/mirabile/qualifications/image-cpu.json", "src/plugins/mirabile/qualifications/asr-cpu.json", "src/plugins/mirabile/qualifications/audio-conversion-cpu.json", "src/plugins/mirage/qualifications/initial-cpu.json", "src/plugins/mirage/qualifications/index.json"]);
const ROW_KEYS = ["class", "artifactIds", "modelDigests", "projectorDigest", "argvBasis", "executionClass", "measurementHardware", "inputEnvelope", "fixtureDigest", "admission", "core", "samples", "gaps", "requestReceiptSha256", "settlementReceiptSha256", "outcome"];
const CONV_KEYS = ["class", "artifactIds", "modelDigests", "projectorDigest", "argvBasis", "executionClass", "measurementHardware", "inputEnvelope", "fixtureDigest", "variants", "outcome"];
const VARIANT_KEYS = ["variantId", "inputSha256", "wavSha256", "argvBasis", "admission", "core", "samples", "gaps", "requestReceiptSha256", "settlementReceiptSha256", "outcome"];
const OUTCOME_KEYS = ["usable", "normalRetirement", "correctDimensionsOrMedia", "deadlineMet"];
const CP = Object.freeze(["--parallel", "1", "--batch-size", "2048", "--ubatch-size", "512", "--flash-attn", "auto", "--split-mode", "layer", "--main-gpu", "0"]);
const CONV_ENVELOPE = freeze({ formats: freeze(["webm-opus", "wav-pcm16"]), inputBytes: 16777216, maximumSeconds: 120, wav: freeze({ format: 1, bits: 16, channels: freeze([1, 2]), minimumRate: 8000, maximumRate: 192000 }), output: freeze({ format: 1, bits: 16, channels: 1, sampleRate: 16000, bytes: 4194304 }) });
function positional(tokens, index, ...expected) {
  if (index + expected.length > tokens.length) fail("argv_invalid");
  for (let offset = 0; offset < expected.length; offset += 1) if (tokens[index + offset] !== expected[offset]) fail("argv_invalid");
}
// R18 observed argv is positional (AUX3a).  The record form substitutes held content
// identities for private model/projector/input/output paths and omits the port pair.
function observedLlama(cls, value, identity) {
  if (!Array.isArray(value) || value.some(token => typeof token !== "string" || !token || token.includes("\0"))) fail("argv_invalid");
  positional(value, 0, "--host", "127.0.0.1", "--port"); positional(value, 4, "--no-agent", "--no-ui-mcp-proxy", "--jinja", "--offline", "--device", "none", "--n-gpu-layers", "0", "--model"); positional(value, 14, "--ctx-size");
  if (cls === "embedding") positional(value, 16, "--embedding", "--pooling", "mean", "--parallel", "1");
  else { positional(value, 16, "--mmproj"); positional(value, 18, "--no-mmproj-offload", "--cache-type-k", "q8_0", "--cache-type-v", "q8_0", ...CP); }
  if (value.length !== (cls === "embedding" ? 21 : 35)) fail("argv_invalid");
  if (!/^[0-9]+$/.test(value[3]) || !/^[1-9][0-9]*$/.test(value[15]) || !Number.isSafeInteger(Number(value[15])) || !value[13].startsWith("/") || value[13] === "/") fail("argv_invalid");
  if (cls !== "embedding" && (!value[17].startsWith("/") || value[17] === "/")) fail("argv_invalid");
  const normalized = value.slice(0, 2).concat(value.slice(4));
  normalized[11] = identity.model;
  if (cls !== "embedding") normalized[15] = identity.projector;
  return freeze(normalized);
}
function recordLlama(cls, value, executionClass) {
  if (!Array.isArray(value) || value.some(token => typeof token !== "string" || !token || token.includes("\0"))) fail("argv_invalid");
  if (value.length !== (cls === "embedding" ? 19 : 33)) fail("argv_invalid");
  positional(value, 0, "--host", "127.0.0.1", "--no-agent", "--no-ui-mcp-proxy", "--jinja", "--offline", "--device", "none", "--n-gpu-layers", "0", "--model"); positional(value, 12, "--ctx-size");
  if (cls === "embedding") positional(value, 14, "--embedding", "--pooling", "mean", "--parallel", "1");
  else positional(value, 16, "--no-mmproj-offload", "--cache-type-k", "q8_0", "--cache-type-v", "q8_0", ...CP);
  if (!hex64(value[11]) || (cls !== "embedding" && !hex64(value[15])) || !/^[1-9][0-9]*$/.test(value[13]) || !Number.isSafeInteger(Number(value[13]))) fail("argv_invalid");
  const context = Number(value[13]);
  if (cls === "embedding" ? context !== executionClass.minimumContext : context % 256 || context < executionClass.minimumContext || context > executionClass.maximumContext) fail("argv_invalid");
  return freeze([...value]);
}
function recordConversionArgv(value) {
  if (!Array.isArray(value) || value.length !== 2 || value.some(entry => !Array.isArray(entry) || entry.some(token => typeof token !== "string" || !token || token.includes("\0")) || entry.length !== 27)) fail("argv_invalid");
  for (const [index, entry] of value.entries()) {
    positional(entry, 0, "-nostdin", "-hide_banner", "-loglevel", "error", "-n", "-protocol_whitelist", "file", "-f", index === 0 ? "matroska" : "wav", "-i");
    positional(entry, 11, "-map", "0:a:0", "-vn", "-sn", "-dn", "-threads", "1", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-f", "wav");
    if (!hex64(entry[10]) || !hex64(entry[26])) fail("argv_invalid");
  }
  return freeze(value.map(entry => freeze([...entry])));
}
function normalizedConversion(value, demuxer, inputSha, wavSha) {
  if (!Array.isArray(value) || value.some(token => typeof token !== "string" || !token || token.includes("\0")) || value.length !== 27) fail("argv_invalid");
  positional(value, 0, "-nostdin", "-hide_banner", "-loglevel", "error", "-n", "-protocol_whitelist", "file", "-f", demuxer, "-i");
  positional(value, 11, "-map", "0:a:0", "-vn", "-sn", "-dn", "-threads", "1", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-f", "wav");
  if (!value[10].startsWith("/") || !value[26].startsWith("/") || !hex64(inputSha) || !hex64(wavSha)) fail("argv_invalid");
  const normalized = [...value];
  normalized[10] = inputSha;
  normalized[26] = wavSha;
  return freeze(normalized);
}
function envelopeFor(cls, value, scope) {
  if (cls === "embedding" && (!exact(value, ["maxBatchItems", "dimension", "nativeContext"]) || value.maxBatchItems !== 16 || value.dimension !== 384 || (scope && value.dimension !== scope.embedding.dimension) || !positive(value.nativeContext))) fail("envelope_invalid");
  if (cls === "image" && (!exact(value, ["imageBytes", "imagePixels", "width", "height"]) || !positive(value.imageBytes) || !positive(value.imagePixels) || !positive(value.width) || !positive(value.height) || value.width * value.height !== value.imagePixels || (scope && (value.imageBytes !== scope.limits.imageBytes || value.imagePixels !== scope.limits.imagePixels || value.width !== scope.image.width || value.height !== scope.image.height)))) fail("envelope_invalid");
  if (cls === "audio-conversion" && canonical(value) !== canonical(CONV_ENVELOPE)) fail("envelope_invalid");
  if (cls === "asr" && (!exact(value, ["maxWavBytes", "maxRecordingSeconds", "sampleRate", "channels", "bits", "maximumWordErrorRate"]) || !positive(value.maxWavBytes) || !positive(value.maxRecordingSeconds) || value.sampleRate !== 16000 || value.channels !== 1 || value.bits !== 16 || typeof value.maximumWordErrorRate !== "number" || !(value.maximumWordErrorRate > 0 && value.maximumWordErrorRate < 1) || (scope && (value.maxWavBytes !== scope.limits.wavBytes || value.maxRecordingSeconds !== scope.limits.recordingSeconds)))) fail("envelope_invalid");
  return freeze({ ...value });
}
function executionClassShape(cls, value, envelope) {
  if (!exact(value, ["platform", "arch", "backend", "argvTemplateDigest", "minimumContext", "maximumContext", "capacityRule"]) || value.platform !== "linux" || value.arch !== "x64" || value.backend !== BACKEND[cls] || value.capacityRule !== RULE[cls] || !hex64(value.argvTemplateDigest)) fail("basis_invalid");
  if (cls === "audio-conversion" ? value.minimumContext !== null || value.maximumContext !== null : cls === "embedding" ? !positive(value.minimumContext) || value.minimumContext !== value.maximumContext || (envelope && value.minimumContext !== envelope.nativeContext) : !positive(value.minimumContext) || !positive(value.maximumContext) || value.minimumContext % 256 || value.maximumContext % 256 || value.minimumContext > value.maximumContext) fail("basis_invalid");
  return freeze({ ...value });
}
function executionClassFor(cls, value, argvBasis, envelope, context) {
  const shaped = executionClassShape(cls, value, envelope);
  if (hash(argvBasis) !== shaped.argvTemplateDigest) fail("basis_invalid");
  if (context !== null && (cls === "embedding" ? context !== shaped.minimumContext : context % 256 || context < shaped.minimumContext || context > shaped.maximumContext)) fail("basis_invalid");
  return shaped;
}
function hardwareFor(value) {
  if (!exact(value, ["host", "kernelRelease", "cpuModels", "affinityCpuIds", "resolvedThreads", "backendBuildInfo"]) || ["host", "kernelRelease", "backendBuildInfo"].some(key => value[key] !== null && typeof value[key] !== "string") || !Array.isArray(value.cpuModels) || value.cpuModels.some(item => typeof item !== "string" || !item) || !Array.isArray(value.affinityCpuIds) || value.affinityCpuIds.some(item => !natural(item)) || (value.resolvedThreads !== null && !positive(value.resolvedThreads))) fail("hardware_invalid");
  return freeze({ host: value.host, kernelRelease: value.kernelRelease, cpuModels: freeze([...value.cpuModels]), affinityCpuIds: freeze([...value.affinityCpuIds]), resolvedThreads: value.resolvedThreads, backendBuildInfo: value.backendBuildInfo });
}
function sourceTreeFor(value) {
  if (!exact(value, ["algorithm", "files", "digest"]) || value.algorithm !== "sha256" || !Array.isArray(value.files) || !hex64(value.digest)) fail("source_invalid");
  const files = value.files.map(item => {
    if (!exact(item, ["path", "mode", "sha256"]) || typeof item.path !== "string" || !item.path || item.path.startsWith("/") || item.path.includes("..") || !/^(?:100644|100755|120000|160000)$/.test(item.mode) || !hex64(item.sha256)) fail("source_invalid");
    return freeze({ path: item.path, mode: item.mode, sha256: item.sha256 });
  });
  for (let index = 1; index < files.length; index += 1) if (files[index - 1].path >= files[index].path) fail("source_invalid");
  if (files.some(item => GENERATED.includes(item.path)) || hash(files) !== value.digest) fail("source_invalid");
  return freeze({ algorithm: "sha256", files: freeze(files), digest: value.digest });
}
function envelopeDigest(cls, scope) {
  const file = name => freeze({ name, sha256: scope.files[name].sha256 });
  const files = cls === "image" ? freeze([file("shapes-40mp.png")]) : cls === "asr" ? freeze([file("speech-browser.webm"), file("speech-reference.txt")]) : cls === "audio-conversion" ? freeze([file("speech-browser.webm")]) : freeze([]);
  const limits = cls === "embedding" ? freeze({ embeddingRequestMs: scope.limits.embeddingRequestMs }) : cls === "image" ? freeze({ imageBytes: scope.limits.imageBytes, imagePixels: scope.limits.imagePixels }) : cls === "audio-conversion" ? freeze({ conversionMs: scope.limits.conversionMs, webmBytes: scope.limits.webmBytes, wavBytes: scope.limits.wavBytes, recordingSeconds: scope.limits.recordingSeconds }) : freeze({ asrMs: scope.limits.asrMs, wavBytes: scope.limits.wavBytes, recordingSeconds: scope.limits.recordingSeconds });
  const section = cls === "embedding" ? scope.embedding : cls === "image" ? scope.image : scope.audio;
  return hash(freeze({ class: cls, section: freeze(section), files, limits }));
}
function identityFor(cls, scope) {
  const model = id => scope.models.find(item => item.id === id);
  if (cls === "embedding") return freeze({ artifactIds: freeze({ llama: scope.artifactId }), model: model("embedding-model").sha256, projector: null });
  if (cls === "image") return freeze({ artifactIds: freeze({ llama: scope.artifactId }), model: model("image-model").sha256, projector: model("image-projector").sha256 });
  if (cls === "asr") return freeze({ artifactIds: freeze({ llama: scope.artifactId }), model: model("asr-model").sha256, projector: model("asr-projector").sha256 });
  return freeze({ artifactIds: freeze({ ffmpeg: scope.audio.fixtureDerivation.tool.sha256 }), model: null, projector: null });
}
function validateScope(scope) {
  const file = key => exact(scope.files[key], ["path", "bytes", "sha256"]) && typeof scope.files[key].path === "string" && scope.files[key].path && positive(scope.files[key].bytes) && hex64(scope.files[key].sha256);
  if (!exact(scope, ["v", "kind", "artifactId", "piArtifactId", "models", "primary", "primarySelection", "files", "order", "embedding", "image", "audio", "limits", "resourcePolicy", "failure"]) || scope.v !== 1 || scope.kind !== "auxiliary" || !hex64(scope.artifactId) || !hex64(scope.piArtifactId)) fail("scope_invalid");
  const ids = ["embedding-model", "image-model", "image-projector", "asr-model", "asr-projector"];
  if (!Array.isArray(scope.models) || scope.models.length !== 5 || scope.models.some((model, index) => !exact(model, ["id", "bytes", "sha256"]) || model.id !== ids[index] || !positive(model.bytes) || !hex64(model.sha256))) fail("scope_invalid");
  if (!exact(scope.primary, ["path", "bytes", "sha256"]) || typeof scope.primary.path !== "string" || !scope.primary.path || !positive(scope.primary.bytes) || !hex64(scope.primary.sha256) || !exact(scope.primarySelection, ["profile", "selectedDeviceIds", "mustRemainUnchanged"]) || scope.primarySelection.profile !== "Quick" || canonical(scope.primarySelection.selectedDeviceIds) !== "[]" || scope.primarySelection.mustRemainUnchanged !== true) fail("scope_invalid");
  if (!exact(scope.files, ["shapes-40mp.png", "speech-browser.webm", "speech-reference.txt"]) || !file("shapes-40mp.png") || !file("speech-browser.webm") || !file("speech-reference.txt") || scope.files["shapes-40mp.png"].sha256 !== "96bddf5ac22edf91316c7cfefdbcfb38624bfdfac9a39bffcbc1157d9dbbec56" || scope.files["speech-browser.webm"].sha256 !== "f981fb6616197c6bd1525928114a6c84ab79b1cbcb545820b17dcaca5326644d" || scope.files["speech-reference.txt"].sha256 !== "496f88961ce1ffaff4b6a0657ba4c96a9860ce5053e0c9ee4ff4deecb906a141") fail("scope_invalid");
  if (canonical(scope.order) !== canonical(["embedding-start-and-batch", "primary-load", "image", "audio-conversion-webm-full", "audio-conversion-wav-prefix80", "asr-webm-full", "primary-retire", "embedding-retire"])) fail("scope_invalid");
  if (!exact(scope.embedding, ["batch", "dimension", "requestCount"]) || !Array.isArray(scope.embedding.batch) || scope.embedding.batch.length !== 16 || scope.embedding.batch.some(item => typeof item !== "string" || !item) || scope.embedding.dimension !== 384 || scope.embedding.requestCount !== 1) fail("scope_invalid");
  if (!exact(scope.image, ["width", "height", "pixels", "prompt", "requiredPhrases", "requestCount"]) || scope.image.width !== 8000 || scope.image.height !== 5000 || scope.image.pixels !== 40000000 || scope.image.width * scope.image.height !== scope.image.pixels || typeof scope.image.prompt !== "string" || !scope.image.prompt || !Array.isArray(scope.image.requiredPhrases) || scope.image.requiredPhrases.length !== 3 || scope.image.requiredPhrases.some(item => typeof item !== "string" || !item) || scope.image.requestCount !== 1) fail("scope_invalid");
  const audio = scope.audio;
  if (!exact(audio, ["sourceSeconds", "decodedSampleRate", "decodedChannels", "decodedBits", "decodedFrames", "decodedSeconds", "maximumWordErrorRate", "requiredEndWords", "requestCount", "note", "conversionVariants", "fixtureDerivation"]) || audio.sourceSeconds !== 120 || audio.decodedSampleRate !== 16000 || audio.decodedChannels !== 1 || audio.decodedBits !== 16 || !positive(audio.decodedFrames) || typeof audio.decodedSeconds !== "number" || !(audio.decodedSeconds > 0 && audio.decodedSeconds <= 120) || typeof audio.maximumWordErrorRate !== "number" || !(audio.maximumWordErrorRate > 0 && audio.maximumWordErrorRate < 1) || !Array.isArray(audio.requiredEndWords) || !audio.requiredEndWords.length || audio.requiredEndWords.some(item => typeof item !== "string" || !item) || audio.requestCount !== 1 || typeof audio.note !== "string" || !audio.note) fail("scope_invalid");
  const variants = audio.conversionVariants;
  if (!Array.isArray(variants) || variants.length !== 2 || !exact(variants[0], ["id", "demuxer", "sourceFixtureId", "sourceSha256", "inputBytes", "inputSha256", "normalized", "asr"]) || variants[0].id !== "webm-full" || variants[0].demuxer !== "matroska" || variants[0].sourceFixtureId !== "speech-browser.webm" || !exact(variants[0].normalized, ["frames", "fileBytes", "fileSha256"]) || variants[0].normalized.frames !== audio.decodedFrames || variants[0].asr !== true || !exact(variants[1], ["id", "demuxer", "sourceFixtureId", "sourceSha256", "inputBytes", "inputSha256", "normalized", "asr"]) || variants[1].id !== "wav-stereo48000-prefix80" || variants[1].demuxer !== "wav" || variants[1].sourceFixtureId !== "speech-browser.webm" || !exact(variants[1].normalized, ["frames", "fileBytes", "fileSha256", "pcmSha256"]) || variants[1].asr !== false) fail("scope_invalid");
  for (const [index, variant] of variants.entries()) { if (!positive(variant.inputBytes) || variant.sourceSha256 !== "f981fb6616197c6bd1525928114a6c84ab79b1cbcb545820b17dcaca5326644d" || !hex64(variant.inputSha256) || !positive(variant.normalized.frames) || !positive(variant.normalized.fileBytes) || !hex64(variant.normalized.fileSha256) || (index === 1 && !hex64(variant.normalized.pcmSha256))) fail("scope_invalid"); }
  const derivation = audio.fixtureDerivation;
  if (!exact(derivation, ["id", "output", "materialization", "tool", "argv", "env", "timeoutMs", "attempts"]) || derivation.id !== "wav-stereo48000-prefix80" || typeof derivation.output !== "string" || !derivation.output || typeof derivation.materialization !== "string" || !derivation.materialization || !exact(derivation.tool, ["path", "version", "sha256"]) || typeof derivation.tool.path !== "string" || !derivation.tool.path || typeof derivation.tool.version !== "string" || !derivation.tool.version || !hex64(derivation.tool.sha256) || !Array.isArray(derivation.argv) || derivation.argv.some(item => typeof item !== "string") || !exact(derivation.env, ["PATH", "LANG", "LC_ALL", "TZ"]) || Object.values(derivation.env).some(item => typeof item !== "string" || !item) || derivation.timeoutMs !== 30000 || derivation.attempts !== 1) fail("scope_invalid");
  if (!exact(scope.limits, ["modelLoadMs", "imageMs", "asrMs", "embeddingRequestMs", "conversionMs", "webmBytes", "wavBytes", "recordingSeconds", "imageBytes", "imagePixels", "memoryPollMs", "specialistConcurrency", "specialistQueue", "retries", "downloads"]) || scope.limits.modelLoadMs !== 120000 || scope.limits.imageMs !== 120000 || scope.limits.asrMs !== 180000 || scope.limits.embeddingRequestMs !== 120000 || scope.limits.conversionMs !== 30000 || scope.limits.webmBytes !== 16777216 || scope.limits.wavBytes !== 4194304 || scope.limits.recordingSeconds !== 120 || scope.limits.imageBytes !== 67108864 || scope.limits.imagePixels !== 40000000 || scope.limits.memoryPollMs !== 50 || scope.limits.specialistConcurrency !== 1 || scope.limits.specialistQueue !== 0 || scope.limits.retries !== 0 || scope.limits.downloads !== 0) fail("scope_invalid");
  if (typeof scope.resourcePolicy !== "string" || !scope.resourcePolicy || scope.resourcePolicy.length > 1024 || typeof scope.failure !== "string" || !scope.failure || scope.failure.length > 1024) fail("scope_invalid");
}
function admissionFor(value, scope) {
  if (!exact(value, ["totalRamBytes", "freeRamBytes", "reserveBytes", "topologyAllowanceBytes", "outstandingAuxiliaryBytes", "pendingAccelerationBytes", "provisionalCapBytes", "allResourceChecksPassed"]) || !value.totalRamBytes || !value.freeRamBytes || ["reserveBytes", "topologyAllowanceBytes", "outstandingAuxiliaryBytes", "pendingAccelerationBytes", "provisionalCapBytes"].some(key => !natural(value[key])) || value.allResourceChecksPassed !== true) fail("admission_invalid");
  const reserve = ceilMiB(Math.max(4 * GiB, Math.ceil(value.totalRamBytes / 10))), topology = ceilMiB(value.topologyAllowanceBytes);
  const available = Math.max(0, value.freeRamBytes - reserve - topology - value.outstandingAuxiliaryBytes - value.pendingAccelerationBytes), cap = Math.floor(available / (2 * MiB)) * MiB;
  if (value.reserveBytes !== reserve || value.provisionalCapBytes !== cap) fail("admission_invalid");
  return cap;
}
function deadlineWindow(cls, scope) {
  if (cls === "audio-conversion") return scope.limits.conversionMs;
  if (cls === "embedding") return scope.limits.modelLoadMs + scope.limits.embeddingRequestMs;
  if (cls === "image") return scope.limits.modelLoadMs + scope.limits.imageMs;
  return scope.limits.modelLoadMs + scope.limits.asrMs;
}
function checkSamples(samples, windowNs) {
  if (!Array.isArray(samples) || !samples.length) fail("samples_invalid");
  let previous = -1;
  for (const sample of samples) { if (!exact(sample, ["elapsedNs", "rssBytes", "hwmBytes", "freeRamBytes", "resourceCheckPassed"]) || !natural(sample.elapsedNs) || sample.elapsedNs <= previous || !natural(sample.rssBytes) || !natural(sample.hwmBytes) || sample.hwmBytes < sample.rssBytes || !natural(sample.freeRamBytes) || sample.resourceCheckPassed !== true) fail("samples_invalid"); previous = sample.elapsedNs; }
  return samples.at(-1).elapsedNs <= windowNs;
}
function checkGaps(gaps) {
  if (!Array.isArray(gaps)) fail("gaps_invalid");
  for (const gap of gaps) if (!exact(gap, ["startNs", "endNs", "reason"]) || !natural(gap.startNs) || !natural(gap.endNs) || gap.endNs <= gap.startNs || typeof gap.reason !== "string" || !gap.reason) fail("gaps_invalid");
}
function samplesPeak(samples, gaps, windowNs, gate) {
  try {
    const deadline = checkSamples(samples, windowNs);
    checkGaps(gaps);
    return freeze({ deadline, peak: samples.reduce((max, sample) => Math.max(max, sample.rssBytes, sample.hwmBytes), 0) });
  } catch { gate("samples"); return null; }
}
function resourceGated(failures, prefixes) { return prefixes.some(prefix => [...failures].some(code => code.startsWith(prefix))); }
function primaryFor(value, scope) {
  const side = side => exact(side, ["path", "bytes", "sha256"]) && typeof side.path === "string" && side.path && positive(side.bytes) && hex64(side.sha256);
  if (!exact(value, ["before", "after"]) || !side(value.before) || !side(value.after) || value.before.sha256 !== scope.primary.sha256 || value.before.bytes !== scope.primary.bytes || value.after.sha256 !== scope.primary.sha256 || value.after.bytes !== scope.primary.bytes) fail("primary_invalid");
  return freeze({ before: freeze({ ...value.before }), after: freeze({ ...value.after }) });
}
function recordFor(cls, row, ctx, resolve, link, failures) {
  const { scope } = ctx;
  const local = new Set();
  const gate = code => { local.add(code); failures.add(`${cls}_${code}`); };
  const identity = identityFor(cls, scope);
  const modelKeys = cls === "embedding" ? { "embedding-model": scope.models[0].sha256 } : cls === "image" ? { "image-model": scope.models[1].sha256 } : cls === "asr" ? { "asr-model": scope.models[3].sha256 } : {};
  const envelopeDigestValue = envelopeDigest(cls, scope);
  if (!exact(row, cls === "audio-conversion" ? CONV_KEYS : ROW_KEYS) || row.class !== cls) gate("keys");
  if (canonical(row.artifactIds) !== canonical(identity.artifactIds) || canonical(row.modelDigests) !== canonical(modelKeys) || row.projectorDigest !== identity.projector) gate("identity");
  if (row.fixtureDigest !== envelopeDigestValue) gate("fixture");
  let envelope = null;
  try { envelope = envelopeFor(cls, row.inputEnvelope, scope); } catch { gate("envelope"); }
  let hardware = null;
  try { hardware = hardwareFor(row.measurementHardware); } catch { gate("hardware"); }
  if (cls !== "audio-conversion") {
    const windowNs = deadlineWindow(cls, scope) * 1e6;
    let argvBasis = null;
    try { argvBasis = observedLlama(cls, row.argvBasis, identity); } catch { gate("argv"); }
    let executionClass = null;
    try { if (argvBasis && envelope) executionClass = executionClassFor(cls, row.executionClass, argvBasis, envelope, Number(row.argvBasis[15])); } catch { gate("basis"); }
    const sampleFacts = samplesPeak(row.samples, row.gaps, windowNs, gate);
    let core = null;
    try {
      if (!exact(row.core, ["estimateBytes", "receiptSha256", "reason"])) fail("core_invalid");
      if (cls === "embedding") { if (row.core.estimateBytes !== 0 || row.core.receiptSha256 !== null || row.core.reason !== "no_full_equivalent_fit_helper") fail("core_invalid"); core = 0; }
      else { if (row.core.reason !== "core-measure" || !hex64(row.core.receiptSha256) || !natural(row.core.estimateBytes) || row.core.receiptSha256 !== link.coreSha256) fail("core_invalid"); core = parseCore(resolve(row.core.receiptSha256)); if (core !== row.core.estimateBytes) fail("core_invalid"); }
    } catch { gate("core"); }
    let cap = 0;
    try { cap = admissionFor(row.admission, scope); } catch { gate("admission"); }
    if (!hex64(row.requestReceiptSha256) || !hex64(row.settlementReceiptSha256)) gate("receipts");
    const settlement = settlementFor(resolve, row.settlementReceiptSha256, false);
    if (!settlement) gate("settlement");
    let outcome = null;
    try { outcome = { usable: false, normalRetirement: false, correctDimensionsOrMedia: false, deadlineMet: false }; featureFor(cls, row, link, scope, resolve, outcome); } catch { gate("feature"); }
    const computed = {
      usable: outcome ? outcome.usable : false,
      normalRetirement: settlement,
      correctDimensionsOrMedia: outcome ? outcome.correctDimensionsOrMedia : false,
      deadlineMet: sampleFacts ? sampleFacts.deadline : false
    };
    if (!exact(row.outcome, OUTCOME_KEYS) || canonical(row.outcome) !== canonical(computed)) gate("outcome");
    const peak = sampleFacts ? sampleFacts.peak : 0;
    const base = Math.max(peak, core ?? 0);
    const upper = cap > 0 ? ceilMiB(base + Math.max(64 * MiB, Math.ceil(base / 4 / MiB) * MiB)) : 0;
    if (upper > 0 && upper > cap) gate("capacity");
    const body = {
      v: 1, class: cls, implementationSourceCommit: ctx.commit, sourceTree: ctx.sourceTree,
      artifactIds: identity.artifactIds, modelDigests: freeze({ ...modelKeys }), projectorDigest: identity.projector,
      argvBasis, executionClass, measurementHardware: hardware, inputEnvelope: envelope, fixtureDigest: envelopeDigestValue,
      measurements: freeze({ coreEstimateBytes: core ?? 0, peakOwnedBytes: peak, provisionalCapBytes: cap, observationDigest: ctx.observationDigest, allResourceChecksPassed: !resourceGated(failures, [`${cls}_admission`, `${cls}_samples`, `${cls}_capacity`]) }),
      limits: freeze({ upperHostBytes: upper, peakGrowthBytes: upper, extraGpuUpperBytes: freeze([]), maxConcurrentJobs: 1, maxQueuedJobs: 0 }),
      outcome: freeze(computed),
      status: local.size === 0 && computed.usable && computed.normalRetirement && computed.correctDimensionsOrMedia && computed.deadlineMet ? "qualified" : "not_qualified"
    };
    return freeze({ record: deepFreeze({ v: 1, id: hash(body), ...body }), local });
  }
  const windowNs = deadlineWindow(cls, scope) * 1e6;
  let pair = null;
  try { if (!Array.isArray(row.argvBasis) || row.argvBasis.length !== 2 || row.argvBasis.some(entry => !Array.isArray(entry) || entry.length !== 27)) fail("argv_invalid"); pair = freeze(row.argvBasis.map(entry => freeze([...entry]))); } catch { gate("argv"); }
  const peaks = [0, 0], caps = [0, 0], deadlines = [false, false], settlements = [false, false];
  for (const index of [0, 1]) {
    const vgate = code => { local.add(code); failures.add(`${cls}_v${index}_${code}`); };
    const expected = scope.audio.conversionVariants[index];
    const variant = Array.isArray(row.variants) ? row.variants[index] : null;
    if (!exact(variant, VARIANT_KEYS) || variant.variantId !== expected.id || variant.inputSha256 !== expected.inputSha256 || variant.wavSha256 !== expected.normalized.fileSha256) vgate("identity");
    let normalized = null;
    try { normalized = normalizedConversion(variant.argvBasis, expected.demuxer, expected.inputSha256, expected.normalized.fileSha256); } catch { vgate("argv"); }
    if (normalized && pair && canonical(pair[index]) !== canonical(normalized)) vgate("argv");
    try { caps[index] = admissionFor(variant.admission, scope); } catch { vgate("admission"); }
    try { if (!exact(variant.core, ["estimateBytes", "receiptSha256", "reason"]) || variant.core.estimateBytes !== 0 || variant.core.receiptSha256 !== null || variant.core.reason !== "no_full_equivalent_fit_helper") fail("core_invalid"); } catch { vgate("core"); }
    const sampleFacts = samplesPeak(variant.samples, variant.gaps, windowNs, vgate);
    if (sampleFacts) { peaks[index] = sampleFacts.peak; deadlines[index] = sampleFacts.deadline; }
    if (!variant || !hex64(variant.requestReceiptSha256) || !hex64(variant.settlementReceiptSha256)) vgate("receipts");
    settlements[index] = variant ? settlementFor(resolve, variant.settlementReceiptSha256, true) && requestForConversion(resolve, variant.requestReceiptSha256) : false;
    if (!settlements[index]) vgate("settlement");
  }
  const peak = Math.max(peaks[0], peaks[1]), cap = Math.min(caps[0], caps[1]);
  const upper = cap > 0 ? ceilMiB(peak + Math.max(64 * MiB, Math.ceil(peak / 4 / MiB) * MiB)) : 0;
  if (upper > 0 && upper > cap) gate("capacity");
  let executionClass = null;
  try { if (pair && envelope) executionClass = executionClassFor(cls, row.executionClass, pair, envelope, null); } catch { gate("basis"); }
  let outcome = null;
  try { outcome = { usable: false, normalRetirement: false, correctDimensionsOrMedia: false, deadlineMet: false }; featureFor(cls, row, link, scope, resolve, outcome); } catch { gate("feature"); }
  const computed = {
    usable: outcome ? outcome.usable : false,
    normalRetirement: settlements[0] && settlements[1],
    correctDimensionsOrMedia: outcome ? outcome.correctDimensionsOrMedia : false,
    deadlineMet: deadlines[0] && deadlines[1]
  };
  if (!exact(row.outcome, OUTCOME_KEYS) || canonical(row.outcome) !== canonical(computed)) gate("outcome");
  const body = {
    v: 1, class: cls, implementationSourceCommit: ctx.commit, sourceTree: ctx.sourceTree,
    artifactIds: identity.artifactIds, modelDigests: freeze({ ...modelKeys }), projectorDigest: identity.projector,
    argvBasis: pair, executionClass, measurementHardware: hardware, inputEnvelope: envelope, fixtureDigest: envelopeDigestValue,
    measurements: freeze({ coreEstimateBytes: 0, peakOwnedBytes: peak, provisionalCapBytes: cap, observationDigest: ctx.observationDigest, allResourceChecksPassed: !resourceGated(failures, ["audio-conversion_v0_admission", "audio-conversion_v0_samples", "audio-conversion_v1_admission", "audio-conversion_v1_samples", "audio-conversion_capacity"]) }),
    limits: freeze({ upperHostBytes: upper, peakGrowthBytes: upper, extraGpuUpperBytes: freeze([]), maxConcurrentJobs: 1, maxQueuedJobs: 0 }),
    outcome: freeze(computed),
    status: local.size === 0 && computed.usable && computed.normalRetirement && computed.correctDimensionsOrMedia && computed.deadlineMet ? "qualified" : "not_qualified"
  };
  return freeze({ record: deepFreeze({ v: 1, id: hash(body), ...body }), local });
}
function parseAuxiliaryRecord(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > 1024 * 1024) fail("record_invalid");
  let value; try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); bounded(value); } catch { fail("record_invalid"); }
  if (exact(value, ["v", "status"]) && value.v === 1 && value.status === "not_qualified") return deepFreeze({ v: 1, status: "not_qualified" });
  if (!exact(value, ["v", "id", "class", "implementationSourceCommit", "sourceTree", "artifactIds", "modelDigests", "projectorDigest", "argvBasis", "executionClass", "measurementHardware", "inputEnvelope", "fixtureDigest", "measurements", "limits", "outcome", "status"])) fail("record_invalid");
  const cls = value.class;
  if (!CLASSES.includes(cls) || value.v !== 1 || !hex64(value.id) || !commit40(value.implementationSourceCommit) || (value.status !== "qualified" && value.status !== "not_qualified")) fail("record_invalid");
  const withoutId = { ...value }; delete withoutId.id;
  if (hash(withoutId) !== value.id) fail("record_invalid");
  let envelope, executionClass, argvBasis, hardware, sourceTree;
  try {
    envelope = envelopeFor(cls, value.inputEnvelope, null);
    executionClass = executionClassShape(cls, value.executionClass, envelope);
    argvBasis = cls === "audio-conversion" ? recordConversionArgv(value.argvBasis) : recordLlama(cls, value.argvBasis, executionClass);
    if (hash(argvBasis) !== executionClass.argvTemplateDigest) fail("basis_invalid");
    hardware = hardwareFor(value.measurementHardware);
    sourceTree = sourceTreeFor(value.sourceTree);
  } catch { fail("record_invalid"); }
  if (!hex64(value.fixtureDigest)) fail("record_invalid");
  const modelKeys = cls === "embedding" ? ["embedding-model"] : cls === "image" ? ["image-model"] : cls === "asr" ? ["asr-model"] : [];
  const artifactKeys = cls === "audio-conversion" ? ["ffmpeg"] : ["llama"];
  if (!exact(value.artifactIds, artifactKeys) || artifactKeys.some(key => !hex64(value.artifactIds[key])) || !exact(value.modelDigests, modelKeys) || modelKeys.some(key => !hex64(value.modelDigests[key]))) fail("record_invalid");
  if ((value.projectorDigest !== null) !== (cls === "image" || cls === "asr") || (value.projectorDigest !== null && !hex64(value.projectorDigest))) fail("record_invalid");
  if (!exact(value.measurements, ["coreEstimateBytes", "peakOwnedBytes", "provisionalCapBytes", "observationDigest", "allResourceChecksPassed"]) || !natural(value.measurements.coreEstimateBytes) || !natural(value.measurements.peakOwnedBytes) || !natural(value.measurements.provisionalCapBytes) || !hex64(value.measurements.observationDigest) || value.measurements.allResourceChecksPassed !== true || (cls === "embedding" || cls === "audio-conversion") !== (value.measurements.coreEstimateBytes === 0)) fail("record_invalid");
  if (!exact(value.limits, ["upperHostBytes", "peakGrowthBytes", "extraGpuUpperBytes", "maxConcurrentJobs", "maxQueuedJobs"]) || !positive(value.limits.upperHostBytes) || value.limits.upperHostBytes % MiB || value.limits.upperHostBytes !== value.limits.peakGrowthBytes || !Array.isArray(value.limits.extraGpuUpperBytes) || value.limits.extraGpuUpperBytes.length !== 0 || value.limits.maxConcurrentJobs !== 1 || value.limits.maxQueuedJobs !== 0) fail("record_invalid");
  if (!exact(value.outcome, OUTCOME_KEYS) || OUTCOME_KEYS.some(key => typeof value.outcome[key] !== "boolean")) fail("record_invalid");
  if (value.status === "qualified" && (value.limits.upperHostBytes > value.measurements.provisionalCapBytes || !value.outcome.usable || !value.outcome.normalRetirement || !value.outcome.correctDimensionsOrMedia || !value.outcome.deadlineMet)) fail("record_invalid");
  return deepFreeze({ ...value, argvBasis, executionClass, measurementHardware: hardware, inputEnvelope: envelope, sourceTree });
}
function matchAuxiliaryRecord(record, expected) {
  if (!plain(record) || !exact(expected, ["class", "artifactIds", "modelDigests", "projectorDigest", "argvBasis", "executionClass", "inputEnvelope"]) ||
      !exact(expected.executionClass, ["platform", "arch", "backend", "argvTemplateDigest", "minimumContext", "maximumContext", "capacityRule"])) fail("match_invalid");
  if (record.v === 1 && record.status === "not_qualified" && !Object.hasOwn(record, "class")) return false;
  return record.class === expected.class &&
    canonical(record.artifactIds) === canonical(expected.artifactIds) &&
    canonical(record.modelDigests) === canonical(expected.modelDigests) &&
    record.projectorDigest === expected.projectorDigest &&
    Array.isArray(record.argvBasis) && canonical(record.argvBasis) === canonical(expected.argvBasis) &&
    plain(record.executionClass) && canonical(record.executionClass) === canonical(expected.executionClass) &&
    canonical(record.inputEnvelope) === canonical(expected.inputEnvelope);
}
function currentAuxiliaryUpperBytes(record, coreEstimateBytes) {
  if (!plain(record) || !plain(record.limits) || !plain(record.measurements) || !CLASSES.includes(record.class) || !Number.isSafeInteger(coreEstimateBytes) || coreEstimateBytes < 0 || !positive(record.limits.upperHostBytes) || !natural(record.measurements.peakOwnedBytes) || !natural(record.measurements.coreEstimateBytes)) fail("record_invalid");
  if (record.class === "embedding" || record.class === "audio-conversion") {
    if (coreEstimateBytes !== 0) fail("current_invalid");
    return record.limits.upperHostBytes;
  }
  if (coreEstimateBytes === 0 || record.measurements.coreEstimateBytes === 0) fail("current_invalid");
  const base = coreEstimateBytes + Math.max(0, record.measurements.peakOwnedBytes - record.measurements.coreEstimateBytes);
  return ceilMiB(base + Math.max(64 * MiB, Math.ceil(base / 4 / MiB) * MiB));
}
function evaluateAuxiliaryQualification(observation, evidence) {
  if (!exact(observation, ["v", "kind", "implementationSourceCommit", "sourceTree", "scopeSha256", "classes", "primary", "failures", "evidenceManifest"]) || observation.v !== 1 || observation.kind !== "auxiliary" || !commit40(observation.implementationSourceCommit)) fail("observation_invalid");
  const evidenceRef = readEvidence(evidence);
  if (observation.scopeSha256 !== evidenceRef.scopeSha256) fail("scope_invalid");
  const scope = evidenceRef.scope;
  validateScope(scope);
  if (!Array.isArray(observation.classes) || observation.classes.length !== 4) fail("observation_invalid");
  const rows = new Map();
  for (const [index, row] of observation.classes.entries()) { if (!plain(row) || row.class !== CLASSES[index] || rows.has(row.class)) fail("observation_invalid"); rows.set(row.class, row); }
  if (!Array.isArray(observation.failures) || observation.failures.some(item => typeof item !== "string" || !item) || new Set(observation.failures).size !== observation.failures.length) fail("observation_invalid");
  let primary, sourceTree, beforeIdentity, afterIdentity;
  try {
    primary = primaryFor(observation.primary, scope);
    sourceTree = sourceTreeFor(observation.sourceTree);
  } catch { fail("observation_invalid"); }
  const manifest = observation.evidenceManifest;
  if (!exact(manifest, ["classes", "primary"]) || !Array.isArray(manifest.classes) || manifest.classes.length !== 4 || !exact(manifest.primary, ["beforeSha256", "afterSha256"]) || !hex64(manifest.primary.beforeSha256) || !hex64(manifest.primary.afterSha256)) fail("manifest_invalid");
  const links = new Map();
  for (const [index, link] of manifest.classes.entries()) {
    const cls = CLASSES[index];
    if (cls !== "audio-conversion" && (!exact(link, ["class", "featureSha256", "coreSha256"]) || link.class !== cls || !hex64(link.featureSha256) || (cls === "embedding" ? link.coreSha256 !== null : !hex64(link.coreSha256)))) fail("manifest_invalid");
    if (cls === "audio-conversion" && (!exact(link, ["class", "featureSha256", "variants"]) || link.class !== cls || !hex64(link.featureSha256) || !Array.isArray(link.variants) || link.variants.length !== 2)) fail("manifest_invalid");
    if (cls === "audio-conversion") for (const [variant, entry] of link.variants.entries()) if (!exact(entry, ["variantId", "settlementSha256", "coreSha256"]) || entry.variantId !== scope.audio.conversionVariants[variant].id || !hex64(entry.settlementSha256) || entry.coreSha256 !== null) fail("manifest_invalid");
    links.set(cls, freeze(link));
  }
  try {
    const identity = blob => { const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(blob)); bounded(value); if (!plain(value) || !Object.keys(value).length) fail("primary_invalid"); return value; };
    beforeIdentity = identity(evidenceRef.resolve(manifest.primary.beforeSha256));
    afterIdentity = identity(evidenceRef.resolve(manifest.primary.afterSha256));
    if (canonical(beforeIdentity) !== canonical(afterIdentity)) fail("primary_invalid");
  } catch { fail("primary_invalid"); }
  const observationDigest = hash(observation);
  // The whole-unit failure set retains the explicitly observed failures in
  // their recorded order, then every class-local failure in stable class
  // order.  A nonempty set is part of the whole-unit predicate: an honest
  // negative never reads as success.
  const failures = new Set(observation.failures);
  const results = [];
  for (const cls of CLASSES) results.push(recordFor(cls, rows.get(cls), { scope, commit: observation.implementationSourceCommit, sourceTree, observationDigest }, evidenceRef.resolve, links.get(cls), failures));
  const records = results.map(result => (result.local.size === 0 ? result.record : null));
  // Whole-unit qualified requires all four classes present, each record
  // genuinely qualified (a non-null not_qualified class is not success), and
  // no retained failure of any kind.
  const qualified = records.every(record => record !== null && record.status === "qualified") && failures.size === 0;
  return deepFreeze({ qualified, failures: freeze([...failures]), records, observationDigest });
}
export { parseAuxiliaryRecord, matchAuxiliaryRecord, currentAuxiliaryUpperBytes, evaluateAuxiliaryQualification };
