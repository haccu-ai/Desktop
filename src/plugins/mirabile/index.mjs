import { imageAccount, accountImages } from "../../lib/image-routes.mjs";
import { join } from "node:path";
import { lstat, mkdir } from "node:fs/promises";
import { generateImageArtifacts } from "./image-generation.mjs";
import { prepareRequiredMedia, describeImage, transcribeAudio, normalizeM4a, startEffectDeadline } from "./media-preparation.mjs";
import { currentAuxiliaryUpperBytes, evaluateAuxiliaryQualification, matchAuxiliaryRecord, parseAuxiliaryRecord } from "./qualification-record.mjs";
import { createRoleOwner } from "./roles.mjs";
import { createSpecialistJobs } from "./specialist-jobs.mjs";
import { imageDefaults } from "./image-options.mjs";
import { specialistToolDefinition } from "./tool-schema.mjs";
export { createMirabileBackup } from "./backup.mjs";

export const descriptor = Object.freeze({
  plugin_id: "mirabile", plugin_contract_version: "1.0.0-p4-mirabile",
  product_contract_refs: ["Product §5 Role Manager", "PA-AUX", "NCB", "G1", "G2", "G3", "U10-U14"],
  provides_capabilities: ["specialist-role-intent", "required-media-preparation", "specialist-effect-admission", "specialist-artifact-validation", "auxiliary-qualification-parsing", "backup-part"],
  requires_capabilities: ["local-connected-media", "hosted-connected-media", "local-auxiliary-capacity", "model-artifact-acquisition", "provider-profile-use", "projects-artifact-lease", "pi-specialist-image-stream", "specialist-parent-context", "local-canonical-target-resolution", "hosted-canonical-target-resolution", "acceleration-status", "target-qualified-acceleration-intent", "import-recovery-status"],
  required_pi_api: ["Pi visible specialist tool and public stream API", "Pi supplied image/ASR target bindings"],
  required_vendor_refs: ["Pi 1.11.0@968e93846beaa5c881d32ed95dd8b7be072e323f", "llama.cpp b13583@3432cc9afa7624e8ce6bf6d6da65f7cf05a40f41", "ffmpeg 7:6.1.1-3ubuntu5 (accepted config/distribution/os-mint22.json and os-noble.json)"],
  allowed_mira_shims: ["S-APP/1"],
  owned_side_effect_families: ["specialist-job-admission", "auxiliary-media-launch", "role-intent-write", "image-preferences-write", "image-artifact-publication"],
  durable_state_owner: "mirabile owns role intent and consumes shipped qualification records", durable_namespaces: ["mirabile/roles.json", "mirabile/image-options.json"],
  instance_scope: "HYBRID", cardinality_key: "MIRA_USER_DATA_ROOT_INCARNATION",
  session_binding_mode: "incarnation registration; effects admit per job",
  pi_providers_registered: [], pi_tools_registered: ["mira_specialist"], pi_hooks_registered: [],
  browser_surface_contributions: ["role-http@1", "media-capability-bridge@1"],
  startup: "constructor is pure; initialize loads role intent, three shipped qualification files, image catalogue and cached asset facts",
  failure_degraded_behavior: "unavailable optional roles never block primary text; debt is preserved, not displayed away",
  shutdown_cleanup: "admissions close synchronously; role and job joins start before either is awaited",
  migration_version_law: "role schema v1 only; malformed bytes preserved with mutations unavailable",
  security_trust_class: "controlled-first-party; bounded loopback auxiliary transport; no secret or host paths in projection"
});

const fail = (code) => { throw Object.assign(new Error(code), { code }); };
const err = (code) => Object.assign(new Error(code), { code });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RASTER_MIME = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };
const MAX_IMAGE_PIXELS = 40000000;
const ROLE_IDS = new Set(["image-understanding", "transcription-asr", "image-generation"]);

export function createMirabile({
  dataRoot, incarnation, assertIncarnation, retirementSignal, qualificationRoot, modelArtifacts,
  providerProfiles, localRuntime, startAuxiliary, streamImage, imageProvider, projects,
  resolveContext, readPrimary, readConnected, connectedImage, connectedAudio, readAcceleration, requestAcceleration, fetchFn, llamaArtifact, ffmpegArtifact,
  readImageCatalogueIdentity,
} = {}) {
  const fn = (value) => typeof value === "function";
  if (typeof dataRoot !== "string" || typeof incarnation !== "string" || !fn(assertIncarnation) ||
      retirementSignal === undefined || typeof qualificationRoot !== "string" ||
      !modelArtifacts || !fn(modelArtifacts.acquire) || !providerProfiles || !fn(providerProfiles.snapshot) ||
      !fn(providerProfiles.acquireUse) || !fn(providerProfiles.readRevision) || !fn(providerProfiles.resolveImageCredentialBinding) ||
      !fn(readImageCatalogueIdentity) ||
      !localRuntime || !localRuntime.auxiliary || !fn(localRuntime.auxiliary.reserve) ||
      !fn(startAuxiliary) || !fn(streamImage) || !imageProvider || !fn(imageProvider.getModels) ||
      !fn(imageProvider.generateImages) || !projects || !fn(projects.acquireSpecialistInput) ||
      !fn(projects.stage) || !fn(projects.publishMany) || !fn(projects.failMany) || !fn(projects.inspectRaster) ||
      !fn(resolveContext) || !fn(readPrimary) || !fn(readAcceleration) || !fn(fetchFn) ||
      !llamaArtifact || !ffmpegArtifact) fail("MIRA_COMPOSITION_INVALID");
  let roleOwner;
  const jobs = createSpecialistJobs({ incarnation, assertIncarnation, retirementSignal,
    assertRoleRevision(revision) { if (!roleOwner) fail("MIRA_COMPOSITION_NOT_BOUND"); roleOwner.assertRevision(revision); } });
  roleOwner = createRoleOwner({
    file: join(dataRoot, "mirabile", "roles.json"), incarnation, assertIncarnation, retirementSignal,
    isJobBusy: jobs.isBusy, qualificationRoot, modelArtifacts, providerProfiles, imageProvider,
    readPrimary, readConnected, readAcceleration, readImageCatalogueIdentity,
  });
  const imagePreferences = imageDefaults(join(dataRoot, "mirabile", "image-options.json"), retirementSignal);
  const scratchRoot = join(dataRoot, "mirabile", "media");
  // The one-time auxiliary qualification binding belongs to the single
  // downstream root composition (E); D exposes only the pure public handle.
  const imagesApi = (...args) => imageProvider.generateImages(...args);
  const capabilities = Object.freeze({ modelArtifacts, startAuxiliary, llamaArtifact, ffmpegArtifact,
    auxiliary: localRuntime.auxiliary, connectedImage, connectedAudio, streamImage, fetchFn, scratchRoot, assertIncarnation,
    inspectRaster: projects.inspectRaster });
  let activated = false, retired = false, initPromise, settled = false;

  const init = () => initPromise ??= (async () => {
    assertIncarnation();
    // Metadata initialization owns the private MIRABILE namespace before role
    // persistence or media scratch use: real, non-symlink directories.
    for (const path of [join(dataRoot, "mirabile"), scratchRoot]) {
      await mkdir(path, { recursive: true, mode: 0o700 });
      const entry = await lstat(path);
      if (!entry.isDirectory() || entry.isSymbolicLink()) fail("MIRA_MIRABILE_NAMESPACE_INVALID");
    }
    assertIncarnation();
    // The role owner's metadata-only initialization failure is the
    // composition's initialization failure: it is propagated, never
    // blanket-swallowed into a settled-but-uninitialized facade.
    await roleOwner.initialize();
    await imagePreferences.initialize();
  })().finally(() => { settled = true; });
  const initialize = () => { init(); return initPromise; };
  const activate = () => {
    assertIncarnation();
    if (retired) fail("MIRA_MIRABILE_NOT_ACTIVE");
    if (!initPromise || !settled) fail("MIRA_MIRABILE_NOT_INITIALIZED");
    if (activated) fail("MIRA_MIRABILE_ALREADY_ACTIVE");
    activated = true;
  };
  const ensure = () => {
    assertIncarnation();
    if (!activated || retired) fail("MIRA_MIRABILE_NOT_ACTIVE");
  };
  const readLease = async (lease) => {
    const buffer = Buffer.allocUnsafe(lease.bytes);
    let offset = 0;
    while (offset < lease.bytes) {
      const { bytesRead } = await lease.handle.read(buffer, offset, lease.bytes - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return offset === lease.bytes ? buffer : buffer.subarray(0, offset);
  };
  const assertParent = (parent) => {
    // U10's resolved trusted parent handle, directly: no invented wrapper.
    if (!parent || typeof parent !== "object" || typeof parent.assertCurrent !== "function" ||
        typeof parent.trackEffect !== "function" || typeof parent.markCleanupDebt !== "function" ||
        typeof parent.assertArtifact !== "function" || typeof parent.conversationId !== "string")
      throw err("MIRA_CONTEXT_INVALID");
  };

  const snapshot = ({ modelIdentity = null } = {}) => {
    ensure();
    return roleOwner.snapshot({ modelIdentity }).then(dto => ({ ...dto, imagePreferences: imagePreferences.snapshot() }));
  };
  const updateAcceleration = async (value, signal) => {
    ensure();
    if (!requestAcceleration) throw Object.assign(new Error("MIRA_ACCELERATION_UNAVAILABLE"), { code: "MIRA_ACCELERATION_UNAVAILABLE" });
    await requestAcceleration(value, signal);
    signal.throwIfAborted();
    return snapshot();
  };
  const mediaCapabilities = (identity, signal) => {
    ensure();
    return roleOwner.mediaCapabilities(identity, signal);
  };
  const update = (roleId, body, signal) => {
    ensure();
    if (roleId === "image-options") return imagePreferences.update(body, signal);
    if (roleId !== "helpers" && !ROLE_IDS.has(roleId)) throw err("MIRA_ROLE_UNKNOWN");
    return roleOwner.update(roleId, body, signal);
  };
  const prepareRequired = async (submission, admittedArtifacts, signal) => {
    ensure();
    const parent = await resolveContext(submission, { kind: "required" });
    assertIncarnation();
    assertParent(parent);
    parent.assertCurrent();
    // The private aggregate carrier: the frozen current-user parts captured
    // from the admitted browser snapshot and the captured canonical target
    // lookup identity.  A missing carrier field is a typed invalid-submission
    // result, never a fallback to a last target or inferred transcript.
    if (!submission || typeof submission !== "object" || !Array.isArray(submission.parts) ||
        !Object.isFrozen(submission.parts) || typeof submission.modelIdentity !== "string" ||
        !Array.isArray(admittedArtifacts)) throw err("MIRA_CONTEXT_INVALID");
    const types = new Set(submission.parts.map(part => part.type));
    const rolesNeeded = types.has("input_audio") ? ["transcription-asr"] : [];
    const beforePrimary = roleOwner.capture().revision;
    const primary = await readPrimary(submission.modelIdentity);
    roleOwner.assertRevision(beforePrimary);
    if (types.has("image") && !primary?.imageCapable) rolesNeeded.push("image-understanding");
    const capture = await roleOwner.resolve(submission.modelIdentity, rolesNeeded, signal);
    assertIncarnation();
    parent.assertCurrent();
    roleOwner.assertRevision(capture.revision);
    const roles = Object.freeze({
      revision: capture.revision,
      bindings: capture.bindings,
      assertCurrent() { roleOwner.assertRevision(capture.revision); },
    });
    return prepareRequiredMedia({ parent, roles, jobs, parts: submission.parts, admittedArtifacts, primary,
      records: roleOwner.qualificationRecords(), capabilities, signal });
  };
  const executeOptional = async (runRef, args, signal) => {
    ensure();
    assertIncarnation();
    if (!["understand_image", "transcribe_audio", "generate_image"].includes(args?.action)) throw err("MIRA_IMAGE_INPUT_INVALID");
    if (args.action === "generate_image") args = { ...args, ...imagePreferences.forRequest(args) };
    const ids = args.action === "generate_image" ? (Array.isArray(args.artifactIds) ? args.artifactIds : []) : [args.artifactId];
    if (args.action === "generate_image" && (typeof args.text !== "string" || !args.text || Buffer.byteLength(args.text, "utf8") > 65536)) throw err("MIRA_IMAGE_INPUT_INVALID");
    // The owner additionally rejects whitespace-only text: the first
    // trim-aware wire rejection must not be allowed to run after model
    // acquisition, fit, reservation and native child start.
    if (args.action === "understand_image" && (typeof args.text !== "string" || !args.text.trim() || Buffer.byteLength(args.text, "utf8") > 65536)) throw err("MIRA_IMAGE_INPUT_INVALID");
    if (args.action !== "generate_image" && (typeof args.artifactId !== "string" || !UUID.test(args.artifactId))) throw err("MIRA_IMAGE_INPUT_INVALID");
    // The selected effect deadline starts before effect preparation
    // (P4-11): context resolution, model acquisition, credential binding,
    // input reads and the request all consume the one effect budget.
    const deadline = startEffectDeadline(args.action === "transcribe_audio" ? "asr" : "image");
    const effectSignal = AbortSignal.any([signal, deadline.signal].filter(Boolean));
    let job = null;
    try {
      const parent = await resolveContext(runRef, { kind: "optional" });
      assertIncarnation();
      assertParent(parent);
      parent.assertCurrent();
      const roleId = {understand_image:"image-understanding", transcribe_audio:"transcription-asr", generate_image:"image-generation"}[args.action];
      const capture = await roleOwner.resolve(parent.modelIdentity, [roleId], effectSignal);
      job = jobs.begin({ context: parent, roleRevision: capture.revision, signal });
      const records = roleOwner.qualificationRecords();
      const roleAssert = () => roleOwner.assertRevision(capture.revision);
    {
      for (const id of ids) parent.assertArtifact(id);
      if (args.action === "generate_image") {
        const binding = capture.bindings["image-generation"];
        if (!binding) throw err("MIRA_ROLE_UNAVAILABLE");
        const inventory = await providerProfiles.snapshot();
        const profile = [...inventory.fixed ?? [],...inventory.compatible ?? []].find((item) => item?.id === binding.credentialProfileId);
        job.assertCurrent(); roleAssert(); parent.assertCurrent();
        if (profile?.available !== true || imageAccount(profile) !== binding.imageProviderId || profile.auth?.configured !== true) throw err("MIRA_ROLE_UNAVAILABLE");
        const model = accountImages(profile,roleOwner.imageCatalogue()).find((item) => item.id === binding.imageModelId && item.provider === binding.imageProviderId);
        if (!model) throw err("MIRA_IMAGE_ROLE_STALE");
        // The real owner accepts exactly one closed request object; the
        // binding itself consumes the shared effect budget.
        const credential = await providerProfiles.resolveImageCredentialBinding({
          profileId: binding.credentialProfileId,
          // The composition seam admits any function; the real owner's is
          // synchronous. Await so the closed request object always carries a
          // numeric revision, never a promise.
          expectedRevision: profile.revision ?? await providerProfiles.readRevision(binding.credentialProfileId),
          signal: effectSignal,
        });
        try {
          job.assertCurrent(); roleAssert(); parent.assertCurrent();
          credential.assertCurrent();
          providerProfiles.assertMediaAccount?.(binding.credentialProfileId,binding.account);
        } catch (error) {
          // A post-acquisition stale check must not leak the real credential
          // capability: release it here, retaining any release failure as job
          // debt, before the failure reaches the job settlement.
          let releaseError;
          try { await credential.release(); } catch (cause) { releaseError = cause; }
          if (releaseError) { try { job.markDebt(releaseError); } catch { /* first debt wins */ } }
          throw error;
        }
        const result = await generateImageArtifacts({ job, args, role: binding, credential, model, imagesApi,
          artifacts: projects, inspectRaster: projects.inspectRaster, fetchFn, deadline });
        // The last parent/job/role currentness recheck happens after the
        // credential/input cleanup in generateImageArtifacts' finally: a
        // cleanup-time invalidation cannot emit a successful result.
        job.assertCurrent(); roleAssert(); parent.assertCurrent();
        await job.finish();
        return result;
      }
      // Current browser attachments are already admitted by the parent;
      // only published managed artifacts require a Projects artifact lease.
      const admitted = parent.readAdmittedMedia?.(args.artifactId);
      const lease = admitted ? null : await projects.acquireSpecialistInput(args.artifactId, job.operationId);
      try {
        // The post-acquisition currentness checks live inside the cleanup
        // scope that owns the lease.
        job.assertCurrent(); roleAssert(); parent.assertCurrent();
        const bytes = admitted ? admitted.bytes : await readLease(lease);
        job.assertCurrent(); roleAssert(); parent.assertCurrent();
        if (args.action === "understand_image") {
          if (!capture.bindings["image-understanding"]) throw err("MIRA_ROLE_UNAVAILABLE");
          // Map the inspected raster type to its declared MIME before
          // comparison; a valid png is image/png, not "png".
          const raster = projects.inspectRaster(bytes);
          const mediaType = RASTER_MIME[raster.type];
          if (!mediaType || mediaType !== (admitted?.mediaType ?? lease.mediaType)) throw err("MIRA_IMAGE_INPUT_INVALID");
          // The selected 40,000,000-pixel input envelope is enforced before
          // native startup: the admitted artifact's raster dimensions, not
          // only its MIME/type agreement, gate the effect.
          if (raster.width * raster.height > MAX_IMAGE_PIXELS) throw err("MIRA_IMAGE_INPUT_INVALID");
          const text = await describeImage({ job, binding: capture.bindings["image-understanding"], record: records.image,
            image: { base64: Buffer.from(bytes).toString("base64"), mediaType }, text: args.text, capabilities, deadline });
          await lease?.release();
          // Cleanup-time invalidation cannot emit a successful result.
          job.assertCurrent(); roleAssert(); parent.assertCurrent();
          await job.finish();
          return Object.freeze({ text });
        }
        if (!capture.bindings["transcription-asr"]) throw err("MIRA_ROLE_UNAVAILABLE");
        const text = await transcribeAudio({ job, asrBinding: capture.bindings["transcription-asr"], records, bytes,
          scratchRoot: scratchRoot, capabilities, deadline });
        await lease?.release();
        // Cleanup-time invalidation cannot emit a successful result.
        job.assertCurrent(); roleAssert(); parent.assertCurrent();
        await job.finish();
        return Object.freeze({ text });
      } catch (error) {
        let releaseError;
        try { await lease?.release(); } catch (cause) { releaseError ??= cause; }
        if (releaseError) job.markDebt(releaseError);
        throw error;
      }
    }
    } catch (error) {
      // A preparation failure before the job began has no writer state to
      // join; the budget clock still stops in the finally.
      if (job) {
        try { job.sealWriters(); await job.drainWriters().catch(() => {}); } catch { /* join already reported */ }
        try { await job.finish(); } catch { /* the retained debt already reached the parent through markDebt */ }
      }
      throw error;
    } finally {
      // The effect budget clock always stops, on success, failure or abort.
      deadline.stop();
    }
  };
  const invalidateProvider = (providerId) => {
    ensure();
    return roleOwner.invalidateProvider(providerId);
  };
  const normalizeM4aDraft = async (bytes, signal) => {
    ensure();
    signal.throwIfAborted();
    const { revision } = roleOwner.capture();
    const job = jobs.beginDraft({ roleRevision: revision, signal });
    let wav;
    try {
      wav = await normalizeM4a({ job, bytes, scratchRoot, capabilities });
      job.assertCurrent();
    } finally {
      await job.finish();
    }
    ensure(); signal.throwIfAborted(); roleOwner.assertRevision(revision);
    return wav;
  };
  const transcribeDraft = async (bytes, signal, identity) => {
    ensure();
    const capture = await roleOwner.resolve(identity, ["transcription-asr"], signal);
    if (!capture.bindings["transcription-asr"]) throw err("MIRA_ROLE_UNAVAILABLE");
    const job = jobs.beginDraft({ roleRevision: capture.revision, signal });
    const deadline = startEffectDeadline("asr");
    try {
      const text = await transcribeAudio({ job, asrBinding: capture.bindings["transcription-asr"],
        records: roleOwner.qualificationRecords(), bytes, scratchRoot, capabilities, deadline });
      job.assertCurrent();
      await job.finish();
      ensure(); signal.throwIfAborted(); roleOwner.assertRevision(capture.revision);
      return Object.freeze({ text });
    } finally {
      deadline.stop();
      await job.finish();
    }
  };
  const resolveArtifactOperation = (operationId, { cleanup = false } = {}) => {
    // Retirement fences normal admissions but must not delete retained
    // cleanup associations: the job owner authenticates both modes itself.
    assertIncarnation();
    return jobs.resolveArtifactOperation(operationId, { cleanup });
  };
  const assertArtifactForOperation = (operationId, artifactId) => {
    assertIncarnation();
    if (typeof operationId !== "string" || !UUID.test(operationId) ||
        typeof artifactId !== "string" || !UUID.test(artifactId)) throw err("MIRA_IMAGE_INPUT_INVALID");
    jobs.assertArtifact(operationId, artifactId);
  };
  const beginRetire = () => {
    if (retired) return;
    retired = true;
    activated = false;
    roleOwner.beginRetire();
    jobs.beginRetire();
  };
  const quiesce = async () => {
    const role = roleOwner.quiesce();
    const work = jobs.quiesce();
    await role;
    await work;
    await imagePreferences.settle();
  };
  return Object.freeze({
    initialize, activate,
    toolDefinition: Object.freeze(specialistToolDefinition),
    snapshot, update, updateAcceleration, mediaCapabilities, prepareRequired, executeOptional, transcribeDraft, normalizeM4aDraft, invalidateProvider,
    resolveArtifactOperation, assertArtifactForOperation,
    beginRetire, quiesce,
    qualification: Object.freeze({ parse: parseAuxiliaryRecord, evaluate: evaluateAuxiliaryQualification, match: matchAuxiliaryRecord, currentUpperBytes: currentAuxiliaryUpperBytes }),
  });
}
