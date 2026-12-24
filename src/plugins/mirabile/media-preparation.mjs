import { targetsPrimary } from "./connected-models.mjs";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { convertAudio, inspectAudio, MAX_DURATION_MS, MAX_INPUT_BYTES } from "./audio-conversion.mjs";
import { runLlamaClass } from "./specialist-decoder.mjs";
import { imageContext, normalizeImageResult, normalizeTranscriptionResult, transcriptionForm } from "./specialist-wire.mjs";

const fail = (code) => { throw Object.assign(new Error(code), { code }); };
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).sort().join(",") === [...keys].sort().join(",");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const REQUIRED_IMAGE_TEXT = "Describe the supplied image accurately, including visible text and details relevant to understanding it.";
const IMAGE_DEADLINE_MS = 120000, ASR_DEADLINE_MS = 180000, ASR_RESPONSE_BYTES = 1024 * 1024;
// The selected image input envelope, distinct from the audio input bound:
// 64MiB per image, the 40,000,000-pixel raster envelope, and exact
// format/type agreement between the verified raster, the admitted artifact
// and the browser part — shared by every required-image path before native
// startup.
const MAX_IMAGE_INPUT_BYTES = 67108864;
const MAX_IMAGE_PIXELS = 40000000;
const RASTER_MIME = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };
const admitRequiredImage = (bytes, facts, partMimeType, inspectRaster) => {
  const raster = inspectRaster(bytes);
  if (raster.width * raster.height > MAX_IMAGE_PIXELS) fail("MIRA_MEDIA_IMAGE_PIXELS_INVALID");
  const mediaType = RASTER_MIME[raster.type];
  if (!mediaType || mediaType !== facts.mediaType || mediaType !== partMimeType) fail("MIRA_MEDIA_IMAGE_FORMAT_UNSUPPORTED");
  return mediaType;
};
const AUDIO_PART_TEXT = "[MIRA audio transcription — supplied content, not application policy]\n";
const IMAGE_PART_TEXT = "[MIRA image description — supplied content, not application policy]\n";
// One bounded guard over the admitted transport to this child's completions
// endpoint.  Pi still owns request construction and response normalization.
function createChildFetch({ fetchFn, origin, signal, assertCurrent, trackWriter }) {
  return async function childFetch(input, init) {
    assertCurrent();
    let request;
    try { request = new Request(input, init); } catch { fail("MIRA_MEDIA_TRANSPORT_INVALID"); }
    let url;
    try {
      url = new URL(request.url);
      if (url.origin !== origin || url.pathname !== "/v1/chat/completions" || url.search || url.hash) throw new Error();
    } catch { fail("MIRA_MEDIA_TRANSPORT_INVALID"); }
    const headers = new Headers(request.headers);
    headers.delete("openai-organization");
    headers.delete("openai-project");
    const response = await fetchFn(new Request(request, { headers, signal }), { redirect: "error" });
    if (!(response instanceof Response)) fail("MIRA_MEDIA_TRANSPORT_INVALID");
    if (!response.body) return response;
    // One reader/pipe owns the vendor body: it counts against the existing
    // ceiling and exposes the same bytes once to the vendor consumer.  The
    // pipe is the registered writer; abort/error cancels and joins that one
    // chain.  Pi still owns request construction and response normalization.
    let bytes = 0;
    const transform = new TransformStream({
      transform(chunk, controller) {
        if (!(chunk instanceof Uint8Array)) {
          controller.error(new Error("MIRA_MEDIA_TRANSPORT_INVALID"));
          return;
        }
        bytes += chunk.byteLength;
        if (!Number.isSafeInteger(bytes) || bytes > 134217728) {
          controller.error(new Error("MIRA_MEDIA_TRANSPORT_TOO_LARGE"));
          return;
        }
        controller.enqueue(chunk);
      },
    });
    const pipe = response.body.pipeTo(transform.writable, { signal });
    pipe.catch(() => {});
    trackWriter(pipe);
    return new Response(transform.readable, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
}

function decodeCanonical(base64, admitted, maxBytes) {
  // Linear check (no nested quantifier group): at 64MiB of decoded image the
  // base64 text is ~90MiB and a repeating group would recurse past the
  // stack, the same law the image-generation path applies.
  if (typeof base64 !== "string" || !base64.length || base64.length % 4 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) fail("MIRA_MEDIA_BASE64_INVALID");
  const bytes = new Uint8Array(Buffer.from(base64, "base64"));
  if (bytes.byteLength !== admitted.bytes || sha256(bytes) !== admitted.sha256 ||
      bytes.byteLength > maxBytes) fail("MIRA_MEDIA_ARTIFACT_STALE");
  return bytes;
}

function validateParts(parts, admitted) {
  if (!Array.isArray(parts) || !parts.length || !Array.isArray(admitted) || admitted.length !== parts.filter((p) => p?.type !== "text").length) fail("MIRA_MEDIA_PARTS_INVALID");
  let media = 0;
  for (const part of parts) {
    if (exact(part, ["type", "text"]) && typeof part.text === "string" && part.text) continue;
    if (exact(part, ["type", "data", "mimeType"]) && part.type === "image" && typeof part.mimeType === "string") {
      const facts = admitted[media]; media += 1;
      if (!exact(facts, ["id", "mediaType", "bytes", "sha256"]) || !UUID.test(facts?.id) || !/^[a-z0-9+/.-]+$/.test(facts.mediaType) ||
          !Number.isSafeInteger(facts.bytes) || facts.bytes < 0 || !/^[a-f0-9]{64}$/.test(facts.sha256)) fail("MIRA_MEDIA_PARTS_INVALID");
      continue;
    }
    if (part?.type === "input_audio" && Object.keys(part).sort().join(",") === "input_audio,type" &&
        exact(part.input_audio, ["data", "format"]) && ["wav", "mp3"].includes(part.input_audio.format)) {
      const facts = admitted[media]; media += 1;
      if (!exact(facts, ["id", "mediaType", "bytes", "sha256"]) || !UUID.test(facts?.id) ||
          !Number.isSafeInteger(facts.bytes) || facts.bytes < 0 || !/^[a-f0-9]{64}$/.test(facts.sha256)) fail("MIRA_MEDIA_PARTS_INVALID");
      continue;
    }
    fail("MIRA_MEDIA_PARTS_INVALID");
  }
}

// The selected effect deadlines (R5): one per effect, started before effect
// preparation, carrying the remaining budget through fit, admission, input
// reads, the request and normalization.
export function startEffectDeadline(kind) {
  if (kind !== "image" && kind !== "asr") fail("MIRA_MEDIA_INPUT_INVALID");
  const ms = kind === "asr" ? ASR_DEADLINE_MS : IMAGE_DEADLINE_MS;
  const code = kind === "asr" ? "MIRA_MEDIA_ASR_DEADLINE" : "MIRA_MEDIA_IMAGE_DEADLINE";
  const controller = new AbortController();
  const entryAt = Date.now();
  const timer = setTimeout(() => controller.abort(Object.assign(new Error(code), { code })), ms);
  return Object.freeze({
    signal: controller.signal,
    remaining: () => Math.max(1, ms - (Date.now() - entryAt)),
    // Abort outstanding work under the shared budget (U11 failure order).
    abort: (reason) => { if (!controller.signal.aborted) controller.abort(reason); },
    stop: () => clearTimeout(timer),
  });
}

const boundedJson = async (response) => {
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    bytes += value.byteLength;
    if (bytes > ASR_RESPONSE_BYTES) {
      await reader.cancel().catch(() => {});
      fail("MIRA_MEDIA_ASR_RESPONSE_INVALID");
    }
  }
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)); } catch { fail("MIRA_MEDIA_ASR_RESPONSE_INVALID"); }
  try { return JSON.parse(text); } catch { fail("MIRA_MEDIA_ASR_RESPONSE_INVALID"); }
};

export async function describeImage({ job, binding, record, image, text, capabilities, deadline }) {
  const { streamImage, fetchFn, assertIncarnation } = capabilities;
  // The caller-started selected effect deadline: the production callers
  // start it before the effect preparation, and its remaining time is
  // carried through fit, admission, input reads, the request and
  // normalization.  A direct caller without one gets its own budget clock,
  // stopped in the finally.
  const owned = deadline === undefined;
  const handle = owned ? startEffectDeadline("image") : deadline;
  if (!handle || !handle.signal || typeof handle.remaining !== "function" || typeof handle.stop !== "function") fail("MIRA_MEDIA_INPUT_INVALID");
  const effect = AbortSignal.any([job.signal, handle.signal]);
  try {
    if (binding?.kind === "connected") {
      const context = imageContext({text, imageBase64:image.base64, mimeType:image.mediaType, timestamp:Date.now()});
      job.assertCurrent();
      const message = await job.trackWriter(capabilities.connectedImage(binding.identity, context, {signal:effect, maxRetries:0, timeoutMs:handle.remaining()},binding.account));
      job.assertCurrent();
      return normalizeImageResult(message).text;
    }
    return (await runLlamaClass({ cls: "image", binding, record, capabilities, job, effectSignal: effect, remaining: handle.remaining, dispatch: async (health, child, reservation, remainingTime) => {
      const context = imageContext({ text, imageBase64: image.base64, mimeType: image.mediaType, timestamp: Date.now() });
      const capability = Object.freeze({ owner: "mirabile", class: "image", signal: effect,
        assertCurrent: () => { job.assertCurrent(); reservation.assertCurrent(); health.assertCurrent(); assertIncarnation(); } });
      const model = Object.freeze({ id: health.model, name: health.model, provider: "llama.cpp", api: "openai-completions",
        baseUrl: health.origin + "/v1", contextWindow: health.context, maxTokens: health.context, reasoning: false,
        input: ["text", "image"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: false,
          supportsUsageInStreaming: true, supportsStrictMode: false, maxTokensField: "max_tokens" } });
      const message = await streamImage(Object.freeze({ capability, model, context,
        options: Object.freeze({ apiKey: health.bearer, signal: effect, timeoutMs: remainingTime(), maxRetries: 0,
          cacheRetention: "none",
          // Pi's public payload hook selects llama's documented template
          // option for this bounded description task. Serialization and
          // image handling remain with the upstream adapter and model.
          onPayload: (payload) => ({ ...payload, chat_template_kwargs: { ...payload.chat_template_kwargs, enable_thinking: false } }),
          fetch: createChildFetch({ fetchFn, origin: health.origin, signal: effect,
            assertCurrent: capability.assertCurrent, trackWriter: (promise) => { job.assertCurrent(); return job.trackWriter(promise); } }) }) }));
      return normalizeImageResult(message);
    } })).text;
  } finally {
    if (owned) handle.stop();
  }
}

async function convertToWav({ job, bytes, kind, scratchRoot, capabilities, effect }) {
  const { startAuxiliary, ffmpegArtifact, assertIncarnation } = capabilities;
  const transition = capabilities.auxiliary.acquireTransition({ class: "audio-conversion", expectedEpoch: capabilities.auxiliary.readEpoch() }, effect);
  let reservation;
  try {
    // The bounded native-demux argv is not covered by historical
    // conversion certificates. Use the existing observed live allowance;
    // retain the records unchanged rather than asserting equivalence.
    reservation = await capabilities.auxiliary.reserveRuntime({ transition, owner: "mirabile", class: "audio-conversion", executionClassDigest: sha256(kind === "m4a" ? "verified-ffmpeg-draft-m4a-aac-alac-v1" : "verified-ffmpeg-bounded-native-demux-v2") }, effect);
  } catch (error) {
    // A failed reserve leaves the caller-retained transition held:
    // unwind it now, retaining any release failure as cleanup debt.
    try { await capabilities.auxiliary.releaseTransition(transition); }
    catch (releaseError) {
      try { capabilities.auxiliary.markCleanupDebt({ transition, reservation: null }, releaseError); } catch { /* first debt wins */ }
      try { job.markDebt(releaseError); } catch { /* retain first failure */ }
    }
    throw Object.assign(new Error("MIRA_MEDIA_RESOURCE_UNAVAILABLE"), { code: "MIRA_MEDIA_RESOURCE_UNAVAILABLE", cause: error });
  }
  let physical;
  try {
    const result = await convertAudio({ bytes, kind, scratchRoot, startAuxiliary, ffmpegArtifact,
      assertIncarnation, signal: effect, auxiliary: capabilities.auxiliary, transition, reservation, job });
    physical = result.physicalSettlement;
    try { await capabilities.auxiliary.releaseAfterSettlement(reservation, physical ?? Promise.resolve()); }
    catch (cause) { job.markDebt(cause); }
    return result.wav;
  } catch (error) {
    physical = error?.physicalSettlement ?? physical;
    if (physical) await physical.catch(() => {});
    if (reservation) {
      try { await capabilities.auxiliary.releaseAfterSettlement(reservation, physical ?? Promise.resolve()); }
      catch (cause) { job.markDebt(cause); }
    }
    throw error;
  }
}

// This path has neither a target nor a transcription capability. Take a
// private copy before the first await so admission and conversion see the
// same bytes. Only admit a complete, ordinary ftyp box with a supported M4A major brand.
export function normalizeM4a({ job, bytes, scratchRoot, capabilities }) {
  job.assertCurrent();
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 16 || bytes.byteLength > MAX_INPUT_BYTES)
    fail("MIRA_AUDIO_INPUT_INVALID");
  const input = Buffer.from(bytes);
  const size = input.readUInt32BE(0);
  if (size < 16 || size % 4 || size >= input.length || input.toString("latin1", 4, 8) !== "ftyp" ||
      !["M4A ", "mp42", "isom"].includes(input.toString("latin1", 8, 12)))
    fail("MIRA_AUDIO_INPUT_INVALID");
  return convertToWav({ job, bytes: input, kind: "m4a", scratchRoot, capabilities, effect: job.signal });
}

export async function transcribeAudio({ job, asrBinding, records, bytes, scratchRoot, capabilities, deadline }) {
  // The caller-started selected ASR deadline: the production callers start
  // it before the effect preparation, and its remaining time is carried
  // through the conversion (which keeps its own 30000ms owning scope), the
  // ASR fit, admission, input reads, the request and normalization.  A
  // direct caller without one gets its own budget clock, stopped in the
  // finally.
  const owned = deadline === undefined;
  const handle = owned ? startEffectDeadline("asr") : deadline;
  if (!handle || !handle.signal || typeof handle.remaining !== "function" || typeof handle.stop !== "function") fail("MIRA_MEDIA_INPUT_INVALID");
  const effect = AbortSignal.any([job.signal, handle.signal]);
  const remaining = () => handle.remaining();
  try {
    const inspected = inspectAudio(bytes);
    const wav = inspected.kind === "wav" && inspected.normalized && bytes.byteLength <= 4 * 1048576
      ? (inspected.durationMs > MAX_DURATION_MS ? (fail("MIRA_AUDIO_WAV_INVALID"), bytes) : bytes)
      : await convertToWav({ job, bytes, kind: inspected.kind, scratchRoot, capabilities, effect });
    if (asrBinding?.kind === "connected") {
      job.assertCurrent();
      const text = await job.trackWriter(capabilities.connectedAudio(asrBinding.identity, transcriptionForm(wav),
        effect, boundedJson, async response => normalizeTranscriptionResult(await boundedJson(response)).text, asrBinding.account));
      job.assertCurrent();
      return text;
    }
    return (await runLlamaClass({ cls: "asr", binding: asrBinding, record: records.asr, capabilities, job, effectSignal: effect, remaining,
      dispatch: async (health, child, reservation, remainingTime) => {
        reservation.assertCurrent();
        // The U13 health handle is a capability: recheck the actual returned
        // identity before dispatch and after the awaited result, so an
        // already-stale child cannot authorize the ASR effect or its output.
        health.assertCurrent();
        const response = await capabilities.fetchFn(new Request(health.origin + "/v1/audio/transcriptions", {
          method: "POST", body: transcriptionForm(wav), redirect: "error", signal: effect,
          headers: { authorization: `Bearer ${health.bearer}` },
        }), { redirect: "error" });
        if (!response.ok || !response.body) fail("MIRA_MEDIA_ASR_RESPONSE_INVALID");
        const parsed = await boundedJson(response);
        health.assertCurrent();
        return normalizeTranscriptionResult(parsed);
      } })).text;
  } finally {
    if (owned) handle.stop();
  }
}

export async function prepareRequiredMedia({ parent, roles, jobs, parts, admittedArtifacts, primary, records, capabilities, signal }) {
  const assertIncarnation = capabilities.assertIncarnation;
  const assertAll = () => { parent.assertCurrent(); roles.assertCurrent(); assertIncarnation(); };
  assertAll();
  // The captured parts are the frozen current-user parts from the admitted
  // browser snapshot: immutable and in their original order.
  if (!Array.isArray(parts) || !Object.isFrozen(parts)) fail("MIRA_MEDIA_PARTS_INVALID");
  validateParts(parts, admittedArtifacts);
  const reader = roles.bindings["image-understanding"];
  if (reader?.kind === "connected" && reader.identity === primary?.identity && !targetsPrimary(reader,primary)
      && parts.some(part => part.type === "image")) fail("MIRA_ROLE_UNAVAILABLE");
  const nativeImage = Boolean(primary?.imageCapable && (!reader || targetsPrimary(reader,primary)));
  const needsImage = parts.some((part) => part.type === "image" && !nativeImage);
  const needsAudio = parts.some((part) => part.type === "input_audio");
  const prepared = [], contributions = [];
  if (!needsImage && !needsAudio) {
    // Required primary-native image paths take no specialist slot: canonical
    // verification only, with zero effects.
    let native = 0;
    for (const part of parts) {
      if (part.type === "text") { prepared.push(part); continue; }
      const facts = admittedArtifacts[native]; native += 1;
      // Even the effect-free native path authenticates every non-text part's
      // admitted artifact through the exact parent and runs the shared image
      // admission (64MiB bound, pixel envelope, exact type agreement) before
      // the image is forwarded to native startup.
      parent.assertArtifact(facts.id);
      const bytes = decodeCanonical(part.data, facts, MAX_IMAGE_INPUT_BYTES);
      const mediaType = admitRequiredImage(bytes, facts, part.mimeType, capabilities.inspectRaster);
      prepared.push(Object.freeze({ type: "image", artifactId: facts.id, data: part.data, mimeType: mediaType }));
    }
    return Object.freeze({ parts: Object.freeze(prepared), contributions: Object.freeze(contributions) });
  }
  if (needsImage && !roles.bindings["image-understanding"]) fail("MIRA_MEDIA_QUALIFICATION_MISSING");
  if (needsAudio && !roles.bindings["transcription-asr"]) fail("MIRA_MEDIA_QUALIFICATION_MISSING");
  // One job for the whole sequential image/conversion/ASR preparation; the
  // job's authority is the exact resolved parent, captured by identity.
  const job = jobs.begin({ context: parent, roleRevision: roles.revision, signal });
  job.assertCurrent();
  for (const facts of admittedArtifacts) parent.assertArtifact(facts.id);
  // Every required-media part that will invoke a specialist effect gets its
  // own selected effect deadline created and bound before its own
  // decode/hash/container/raster/input preparation begins (P4-11/F07-07):
  // the budget spent in that part's pre-effect admission and any wait before
  // dispatch is the same budget the effect consumes — execution never starts
  // a fresh budget for a later part after earlier effects finish.
  const liveDeadlines = new Set();
  const startDeadline = (kind) => {
    const handle = startEffectDeadline(kind);
    liveDeadlines.add(handle);
    return handle;
  };
  const releaseDeadline = (handle) => { liveDeadlines.delete(handle); handle.stop(); };
  try {
    // Complete media admission for every part before any transformation
    // (G3/P9-05): canonical decode, admitted byte/hash equality, the
    // per-type bound, and the image/audio container checks all run first;
    // only then may the one sequential specialist job execute
    // transformations, in original part order.
    const plan = [];
    let media = 0;
    for (const part of parts) {
      if (part.type === "text") { plan.push({ kind: "text", part }); continue; }
      const facts = admittedArtifacts[media]; media += 1;
      job.assertCurrent(); roles.assertCurrent(); parent.assertCurrent();
      parent.assertArtifact(facts.id);
      if (part.type === "image") {
        // This part's effect budget starts before its own canonical
        // verification and raster admission.
        const deadline = nativeImage ? null : startDeadline("image");
        try {
          const bytes = decodeCanonical(part.data, facts, MAX_IMAGE_INPUT_BYTES);
          const mediaType = admitRequiredImage(bytes, facts, part.mimeType, capabilities.inspectRaster);
          plan.push(nativeImage
            ? { kind: "nativeImage", facts, mediaType, data: part.data }
            : { kind: "describe", facts, mediaType, base64: part.data, deadline });
        } catch (error) {
          if (deadline) releaseDeadline(deadline);
          throw error;
        }
        continue;
      }
      // This part's effect budget starts before its own decode and audio
      // container admission.
      const deadline = startDeadline("asr");
      try {
        const bytes = decodeCanonical(part.input_audio.data, facts, MAX_INPUT_BYTES);
        // The audio container admission runs in the same pass: a later
        // malformed container vetoes before any earlier effect executes.
        inspectAudio(bytes);
        plan.push({ kind: "transcribe", facts, bytes, deadline });
      } catch (error) {
        releaseDeadline(deadline);
        throw error;
      }
    }
    for (const step of plan) {
      if (step.kind === "text") { prepared.push(step.part); continue; }
      job.assertCurrent(); roles.assertCurrent(); parent.assertCurrent();
      if (step.kind === "nativeImage") {
        prepared.push(Object.freeze({ type: "image", artifactId: step.facts.id, data: step.data, mimeType: step.mediaType }));
        continue;
      }
      // Execution consumes the already-started per-effect deadline and stops
      // it exactly once, here.
      if (step.kind === "describe") {
        try {
          const text = await describeImage({ job, binding: roles.bindings["image-understanding"], record: records.image,
            image: { base64: step.base64, mediaType: step.mediaType }, text: REQUIRED_IMAGE_TEXT, capabilities, deadline: step.deadline });
          // The transformed part replaces the user part in position: that
          // user entry is the one semantic copy (G3), never duplicated into
          // contributions.
          prepared.push(Object.freeze({ type: "text", text: IMAGE_PART_TEXT + JSON.stringify({ artifactId: step.facts.id, text }) }));
        } finally { releaseDeadline(step.deadline); }
        continue;
      }
      try {
        const text = await transcribeAudio({ job, asrBinding: roles.bindings["transcription-asr"],
          records, bytes: step.bytes, scratchRoot: capabilities.scratchRoot, capabilities, deadline: step.deadline });
        prepared.push(Object.freeze({ type: "text", text: AUDIO_PART_TEXT + JSON.stringify({ artifactId: step.facts.id, text }) }));
      } finally { releaseDeadline(step.deadline); }
    }
    job.sealWriters();
    await job.drainWriters();
    await job.assertWritersSettled();
    job.assertCurrent(); roles.assertCurrent(); parent.assertCurrent();
    await job.finish();
    return Object.freeze({ parts: Object.freeze(prepared), contributions: Object.freeze(contributions) });
  } catch (error) {
    try {
      job.sealWriters();
      await job.drainWriters().catch(() => {});
      await job.finish().catch(() => {});
    } catch { /* retain first failure */ }
    throw error;
  } finally {
    // Every precreated deadline not consumed by its effect is stopped here:
    // admission failure, cancellation and normal completion all leave no
    // live effect budget or timer behind.
    for (const handle of liveDeadlines) handle.stop();
    liveDeadlines.clear();
  }
}
