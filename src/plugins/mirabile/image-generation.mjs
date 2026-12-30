import { imageEndpoint, sdkImage } from "../../lib/image-routes.mjs";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { createHash } from "node:crypto";
import { imageOptions } from "./image-options.mjs";
import { createImageFetch } from "./image-transport.mjs";
import { startEffectDeadline } from "./media-preparation.mjs";

const fail = (code) => { throw Object.assign(new Error(code), { code }); };
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).sort().join(",") === [...keys].sort().join(",");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const RASTER_MIME = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };
const RASTER_EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };
// Distinct, non-alternative admission bounds (the effect deadline budget
// lives with the shared startEffectDeadline owner).
const MAX_OUTPUT_IMAGE_BYTES = 67108864;
const MAX_REFERENCE_BYTES = 16777216;
const MAX_TEXT_BYTES = 1048576;
const MAX_IMAGE_PARTS = 2000;
// The selected Pi OpenRouter image API returns
// api,provider,model,output,stopReason,timestamp plus the optional
// usage/responseId/errorMessage fields: the accepted key set is the real
// vendor shape, not a reimplementation of it.
const RESULT_KEYS = ["api", "compat", "errorMessage", "model", "output", "provider", "responseId", "stopReason", "timestamp", "usage"];
// Linear check (no nested quantifier group): at 64MiB of decoded image the
// base64 text is ~90MiB and a repeating group would recurse past the stack.
const base64Ok = (value) => typeof value === "string" && value.length && value.length % 4 === 0 &&
  /^[A-Za-z0-9+/]*={0,2}$/.test(value);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// One admitted generate_image effect.  The caller holds the credential
// reservation and the caller-started selected effect deadline on entry (it
// began before provider projection and credential binding); its remaining
// time is what the public Pi call receives.  The transport guard is the one
// shared createImageFetch (openrouter chat/completions, 128MiB, one tracked
// pipe).  Staging records every id immediately on return, writes exclusive
// no-follow 0600 descriptor-relative content, syncs and closes, and registers
// the actual write Promise before awaiting it.  Writers are sealed only after
// the output writes; publication is one publishMany of the exact staged ids,
// and the result cell is the owner's complete ArtifactRefs.
export async function generateImageArtifacts({ job, args, role, credential, model, imagesApi, artifacts, inspectRaster, fetchFn, deadline }) {
  if (!job || typeof job.assertCurrent !== "function" || typeof job.trackWriter !== "function" ||
      !credential || typeof credential.assertCurrent !== "function" || typeof credential.release !== "function" ||
      typeof imagesApi !== "function" || !artifacts || typeof artifacts.acquireSpecialistInput !== "function" ||
      typeof artifacts.stage !== "function" || typeof artifacts.publishMany !== "function" ||
      typeof artifacts.failMany !== "function" || typeof inspectRaster !== "function" ||
      typeof role?.imageModelId !== "string" || typeof fetchFn !== "function") fail("MIRA_IMAGE_INPUT_INVALID");
  const assertCurrent = () => { job.assertCurrent(); credential.assertCurrent(); };
  const leases = [];
  const staged = [];
  // The caller-started selected effect deadline: the production caller
  // starts it before provider projection and credential binding, and its
  // remaining budget is carried through the request and normalization.  A
  // direct caller without one gets its own budget clock, stopped in the
  // finally.
  const owned = deadline === undefined;
  const handle = owned ? startEffectDeadline("image") : deadline;
  if (!handle || !handle.signal || typeof handle.remaining !== "function" || typeof handle.stop !== "function") fail("MIRA_IMAGE_INPUT_INVALID");
  const deadlineSignal = handle.signal;
  try {
    assertCurrent();
    if (args?.action !== "generate_image" || typeof args.text !== "string" || !args.text.trim() ||
        Buffer.byteLength(args.text, "utf8") > 65536 ||
        (args.artifactIds !== undefined && (!Array.isArray(args.artifactIds) || args.artifactIds.length > 16 ||
         new Set(args.artifactIds).size !== args.artifactIds.length ||
         args.artifactIds.some((id) => !UUID.test(id))))) fail("MIRA_IMAGE_INPUT_INVALID");
    if (!imageEndpoint(model) || model.provider !== role.imageProviderId || model.id !== role.imageModelId) fail("MIRA_IMAGE_ROLE_STALE");
    if (sdkImage(model) && args.artifactIds?.length) fail("MIRA_IMAGE_INPUT_INVALID");
    const input = [{ type: "text", text: args.text }];
    let referenceBytes = 0;
    for (const id of args.artifactIds ?? []) {
      // acquireSpecialistInput resolves this job and authenticates the id
      // through its retained parent context before any lease is granted.
      const lease = await artifacts.acquireSpecialistInput(id, job.operationId);
      if (!lease || typeof lease.release !== "function") fail("MIRA_IMAGE_INPUT_INVALID");
      // The acquired capability enters the cleanup scope before the
      // post-acquisition currentness/shape checks: a stale check can no
      // longer leak a real reference lease.
      leases.push(lease);
      assertCurrent();
      if (!lease.handle || !Number.isSafeInteger(lease.bytes) ||
          lease.bytes < 1 || lease.bytes > MAX_OUTPUT_IMAGE_BYTES) fail("MIRA_IMAGE_INPUT_INVALID");
      const buffer = Buffer.alloc(lease.bytes);
      let offset = 0;
      while (offset < lease.bytes) {
        const { bytesRead } = await lease.handle.read(buffer, offset, lease.bytes - offset, offset);
        if (!bytesRead) fail("MIRA_IMAGE_BYTES_INVALID");
        offset += bytesRead;
      }
      const bytes = new Uint8Array(buffer);
      assertCurrent();
      if (bytes.byteLength !== lease.bytes || sha256(bytes) !== lease.sha256) fail("MIRA_IMAGE_BYTES_INVALID");
      const mediaType = RASTER_MIME[inspectRaster(bytes)?.type];
      if (!mediaType || mediaType !== lease.mediaType) fail("MIRA_IMAGE_FORMAT_UNSUPPORTED");
      referenceBytes += bytes.byteLength;
      if (referenceBytes > MAX_REFERENCE_BYTES) fail("MIRA_IMAGE_REFERENCE_TOO_LARGE");
      input.push({ type: "image", data: Buffer.from(bytes).toString("base64"), mimeType: mediaType });
    }
    // The one bounded guard per effect; it permits precisely the public Pi
    // chat/completions endpoint and strips only the OpenAI scope headers.
    const signal = AbortSignal.any([job.signal, credential.signal, deadlineSignal].filter(Boolean));
    const effect = imagesApi(model, { input }, {
      ...imageOptions(args),
      apiKey: credential.auth?.apiKey, headers: credential.auth?.headers, env: credential.env,
      ...(sdkImage(model) ? {inspectRaster} : {}),
      signal, timeoutMs: handle.remaining(), maxRetries: 0,
      fetch: createImageFetch({ fetchFn, signal, assertCurrent, model, expectedUrl:imageEndpoint(model),
        trackWriter: (promise) => { assertCurrent(); job.trackWriter(promise); } }),
    });
    job.trackWriter(effect);
    const result = await effect;
    assertCurrent();
    if (!result || typeof result !== "object" || Array.isArray(result) ||
        !Object.keys(result).every((key) => RESULT_KEYS.includes(key)) ||
        !["api", "model", "output", "provider"].every((key) => key in result) ||
        result.stopReason !== "stop" || !Array.isArray(result.output) || !result.output.length) fail("MIRA_IMAGE_RESULT_INVALID");
    const textParts = [];
    const imageParts = [];
    for (const part of result.output) {
      if (part?.type === "text" && typeof part.text === "string" &&
          (exact(part, ["type", "text"]) || exact(part, ["type", "text", "textSignature"]))) textParts.push(part.text);
      else if (exact(part, ["type", "data", "mimeType"]) && part.type === "image") imageParts.push(part);
      else fail("MIRA_IMAGE_RESULT_INVALID");
    }
    if (!imageParts.length || imageParts.length > MAX_IMAGE_PARTS) fail("MIRA_IMAGE_RESULT_INVALID");
    if (Buffer.byteLength(textParts.join("\n"), "utf8") > MAX_TEXT_BYTES) fail("MIRA_IMAGE_RESULT_INVALID");
    let imageBytes = 0;
    const images = [];
    for (const part of imageParts) {
      if (!base64Ok(part.data)) fail("MIRA_IMAGE_BYTES_INVALID");
      const bytes = new Uint8Array(Buffer.from(part.data, "base64"));
      if (Buffer.from(bytes).toString("base64") !== part.data || !bytes.length) fail("MIRA_IMAGE_BYTES_INVALID");
      const mediaType = RASTER_MIME[inspectRaster(bytes)?.type];
      if (!mediaType || mediaType !== part.mimeType) fail("MIRA_IMAGE_FORMAT_UNSUPPORTED");
      imageBytes += bytes.byteLength;
      if (imageBytes > MAX_OUTPUT_IMAGE_BYTES) fail("MIRA_IMAGE_RESULT_TOO_LARGE");
      // U11 deterministic names: image-0001.<verified extension> onward.
      images.push({ bytes, mediaType, fileName: `image-${String(images.length + 1).padStart(4, "0")}.${RASTER_EXT[mediaType]}` });
    }
    // Every result check passed before any staging occurs.  Writers are not
    // sealed before the output writes: each write is registered first.
    for (const image of images) {
      const stage = await artifacts.stage({ owner: "mirabile", mediaType: image.mediaType, fileName: image.fileName,
        retention: "conversation", sourceRevision: job.sourceRevision, operationId: job.operationId });
      // The staged id is recorded immediately on return, before its write can
      // fail; only these owned still-staging ids may later be failed.
      staged.push({ id: stage.id, expected: { revision: 1, operationId: stage.operationId,
        bytes: image.bytes.byteLength, sha256: sha256(image.bytes), mediaType: image.mediaType } });
      const write = (async () => {
        const handle = await open(stage.outputPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        try {
          await handle.writeFile(image.bytes);
          await handle.sync();
          await handle.close();
        } catch (error) {
          // A repeated output-descriptor close failure is actual job cleanup
          // debt (physical descriptor cleanup unproved), retained alongside
          // the original writer failure, never swallowed into it.
          let closeDebt;
          try { await handle.close(); } catch (cause) { closeDebt = cause; }
          if (closeDebt) { try { job.markDebt(closeDebt); } catch { /* first debt wins */ } }
          throw error;
        }
      })();
      job.trackWriter(write);
      await write;
      assertCurrent();
    }
    job.sealWriters();
    await job.drainWriters();
    await job.assertWritersSettled();
    const published = await artifacts.publishMany(staged);
    assertCurrent();
    return Object.freeze({ action: "generate_image", text: textParts.join("\n"),
      artifacts: Object.freeze(published) });
  } catch (error) {
    // U11 failure order: abort outstanding work, seal and join the actual
    // Pi/transport/write writers, verify settlement, and only then fail
    // this job's staged ids — the artifact owner requires writer settlement
    // before cleanup, so failMany runs against settled writers.
    try {
      handle.abort(Object.assign(new Error("MIRA_IMAGE_EFFECT_ABORTED"), { code: "MIRA_IMAGE_EFFECT_ABORTED" }));
    } catch { /* already aborted */ }
    try {
      job.sealWriters();
      await job.drainWriters();
      await job.assertWritersSettled();
    } catch { /* the first failure is the reported one */ }
    if (staged.length) {
      let failDebt;
      try {
        await artifacts.failMany(staged.map((item) => item.id), { owner: "mirabile", operationId: job.operationId });
      } catch (cause) { failDebt = cause; }
      if (failDebt) { try { job.markDebt(failDebt); } catch { /* first debt wins */ } }
    }
    throw error;
  } finally {
    if (owned) handle.stop();
    // Actual input/credential release; a swallowed cleanup failure is not a
    // clean success and is reported as job debt.
    const cleanups = [];
    for (const lease of leases) cleanups.push(lease.release());
    cleanups.push(Promise.resolve().then(() => credential.release()));
    const results = await Promise.allSettled(cleanups);
    const failures = results.filter((item) => item.status === "rejected").map((item) => item.reason);
    if (failures.length) {
      try {
        job.markDebt(failures.length === 1 ? failures[0]
          : Object.assign(new AggregateError(failures, "MIRA_IMAGE_CLEANUP_DEBT"), { code: "MIRA_IMAGE_CLEANUP_DEBT" }));
      } catch { /* the owner retains the same debt */ }
    }
  }
}
