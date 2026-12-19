import { connectedChoices, automaticGeneration } from "./connected-models.mjs";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicReplaceFile } from "../../lib/atomic-file.mjs";
import { parseAuxiliaryRecord } from "./qualification-record.mjs";
import { emptyRoleState, parseRoleState, roleStateBytes } from "./role-state.mjs";

const ids = new Set(["image-understanding", "transcription-asr", "image-generation"]);
const fail = (code) => { throw Object.assign(new Error(code), { code }); };
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const canonical = (value) => Array.isArray(value) ? `[${value.map(canonical).join(",")}]`
  : value && typeof value === "object" ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`
  : JSON.stringify(value);
const byId = (left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
const LOCAL_ROLES = Object.freeze({
  "image-understanding": Object.freeze({ label: "Image Understanding", assets: Object.freeze(["image-model", "image-projector"]), record: "image", optionLabel: "Gemma local image understanding" }),
  "transcription-asr": Object.freeze({ label: "Transcription / ASR", assets: Object.freeze(["asr-model", "asr-projector"]), record: "asr", optionLabel: "Qwen local transcription" }),
});
const ACC_STATUS = { automatic_requested: "ready", provider_managed: "unavailable", engaged: "ready", applying: "busy", pending: "busy", disabled: "unassigned", unconfigured: "unavailable", unavailable: "unavailable", failed: "unavailable", target_only_fallback: "unavailable" };

// The single role owner: G2 role-state persistence plus the five-row Product
// projection and the whole role mutation.  The mutation slot is reserved
// synchronously at update entry and held across every provider/asset await;
// the public assertRevision rejects competing jobs while it is held, and the
// mutation completes its own work with a private own-operation check.
export function createRoleOwner({
  file,
  incarnation,
  assertIncarnation,
  retirementSignal,
  isJobBusy,
  qualificationRoot,
  modelArtifacts,
  providerProfiles,
  imageProvider,
  readPrimary, readConnected = async () => [],
  readAcceleration,
  readImageCatalogueIdentity,
} = {}) {
  const fn = (value) => typeof value === "function";
  if (typeof file !== "string" || !file.startsWith("/") || typeof incarnation !== "string" ||
      !fn(assertIncarnation) || !retirementSignal || !fn(isJobBusy) ||
      typeof qualificationRoot !== "string" || !modelArtifacts || !fn(modelArtifacts.acquire) ||
      !fn(modelArtifacts.readMetadata) ||
      !providerProfiles || !fn(providerProfiles.snapshot) || !fn(providerProfiles.acquireUse) ||
      !imageProvider || !fn(imageProvider.getModels) || !fn(readPrimary) || !fn(readAcceleration) ||
      !fn(readImageCatalogueIdentity))
    fail("MIRA_ROLE_INVALID");
  let state, unavailable = false, retired = false, mutation, mutationWork, provisioningWork, provisioningFailure = null, initialized = false, writeDebt = null;
  // The owner-local retirement fence: beginRetire aborts the owned mutation's
  // atomic writer even when the external incarnation signal has not fired.
  const retireController = new AbortController();
  const records = { image: null, asr: null, conversion: null };
  const assetFacts = new Map();
  let catalogue = null;
  const active = () => {
    if (retired || retirementSignal.aborted) fail("MIRA_ROLE_UNAVAILABLE");
    assertIncarnation();
  };
  const current = () => {
    active();
    if (!initialized || unavailable || !state) fail("MIRA_ROLE_UNAVAILABLE");
    return state;
  };
  // E19 defect #25 — qualification records are observed at every owner
  // operation so a verified qualification becomes visible on Refresh without
  // an app restart; the D06 asset metadata stays initialize-only.
  const reloadQualificationRecords = async () => {
    for (const [key, name] of [["image", "image-cpu.json"], ["asr", "asr-cpu.json"], ["conversion", "audio-conversion-cpu.json"]]) {
      try { records[key] = parseAuxiliaryRecord(await readFile(join(qualificationRoot, name))); } catch { records[key] = null; }
    }
  };
  const initialize = async () => {
    active();
    if (initialized) return current();
    try {
      const entry = await lstat(file);
      if (!entry.isFile() || entry.isSymbolicLink()) fail("MIRA_ROLE_UNAVAILABLE");
      state = parseRoleState(await readFile(file));
    } catch (error) {
      if (error?.code === "ENOENT") state = emptyRoleState();
      else { unavailable = true; throw error.message === "MIRA_ROLE_UNAVAILABLE" ? error : new Error("MIRA_ROLE_UNAVAILABLE"); }
    }
    await reloadQualificationRecords();
    try {
      const models = imageProvider.getModels();
      catalogue = Array.isArray(models) ? models.filter((model) => model && typeof model === "object" && typeof model.id === "string") : null;
    } catch { catalogue = null; }
    // Metadata-only initialization: the declared read-only D06 metadata seam
    // supplies exact configured bytes/SHA plus truthful cached readiness.
    // No acquisition, provisioning, download or extra filesystem call per
    // GET.  The owner becomes initialized only after the complete metadata
    // collection succeeds: a D06 integrity/retirement/busy failure leaves
    // no partially initialized owner and no partial assetFacts projection,
    // so an existing corrupt cache can never be relabelled missing.
    const facts = new Map();
    for (const id of ["image-model", "image-projector", "asr-model", "asr-projector"]) {
      const meta = await modelArtifacts.readMetadata(id, { signal: retirementSignal });
      facts.set(id, { id: meta.id, bytes: meta.bytes, sha256: meta.sha256, cached: meta.cached });
    }
    for (const [id, fact] of facts) assetFacts.set(id, fact);
    initialized = true;
    return state;
  };
  const capture = () => {
    const captured = current();
    const binding = (value) => value === null ? null : Object.freeze({ ...value });
    return Object.freeze({
      revision: captured.revision,
      bindings: Object.freeze({
        "image-understanding": binding(captured.bindings["image-understanding"]),
        "transcription-asr": binding(captured.bindings["transcription-asr"]),
        "image-generation": binding(captured.bindings["image-generation"]),
      }),
    });
  };
  const assertRevision = (revision) => {
    const live = current();
    if (!Number.isSafeInteger(revision) || revision < 0 || mutation || live.revision !== revision)
      fail("MIRA_ROLE_STALE");
  };
  // The frozen G2 identity/freshness seam: exact closed shape, no phantom
  // provider properties and no catalogue-content hash fallback.
  const requireIdentity = async (code) => {
    const identity = await readImageCatalogueIdentity();
    if (!identity || typeof identity !== "object" ||
        Object.keys(identity).sort().join(",") !== "imageCatalogueArtifactId,piGeneration" ||
        !Number.isSafeInteger(identity.piGeneration) || identity.piGeneration < 0 ||
        typeof identity.imageCatalogueArtifactId !== "string" ||
        !/^[0-9a-f]{64}$/.test(identity.imageCatalogueArtifactId))
      fail(code);
    return identity;
  };
  const publicOption = (option) => Object.freeze({ id: option.id, label: option.label, downloadBytes: option.downloadBytes });
  const localOption = (roleId) => {
    const meta = LOCAL_ROLES[roleId];
    const binding = { kind: "local", modelAssetId: meta.assets[0], projectorAssetId: meta.assets[1] };
    // Bind option intent to the configured assets and live admission mode;
    // publication of an offline receipt cannot add or remove vendor ability.
    const id = sha256(canonical({ v: 1, roleId, binding,
      assetShas: [assetFacts.get(meta.assets[0])?.sha256 ?? null, assetFacts.get(meta.assets[1])?.sha256 ?? null],
      admission: "live-native-resource-v1" }));
    // Missing configured assets contribute their exact configured bytes;
    // verified cached assets contribute zero.
    const downloadBytes = meta.assets.reduce((sum, asset) => {
      const fact = assetFacts.get(asset);
      return sum + (fact?.cached ? 0 : fact?.bytes ?? 0);
    }, 0);
    return Object.freeze({ id, label: meta.optionLabel, downloadBytes, binding });
  };
  const localRow = (role, roleId, primary, busy, items) => {
    const meta = LOCAL_ROLES[roleId];
    const binding = role.bindings[roleId];
    const verified = meta.assets.every((asset) => assetFacts.get(asset)?.cached === true);
    const choices = connectedChoices(items, roleId);
    const auto = choices.find(option => option.binding.identity === primary?.identity);
    const override = choices.find(option => option.binding.identity === binding?.identity);
    const native = Boolean(auto || meta.record === "image" && primary?.imageCapable);
    const primaryPath = native && (!binding || binding.identity === primary?.identity && binding.kind === "connected");
    const automaticLabel = native ? auto?.label || primary.label : undefined;
    let status, reason;
    if (primaryPath) { status = "ready"; reason = null; }
    else if (primary === null) { status = binding ? "unavailable" : "unassigned"; reason = "target_unsupported"; }
    else if (busy && binding) { status = "busy"; reason = "resource_busy"; }
    else if (!binding) { status = "unassigned"; reason = null; }
    else if (binding.kind === "connected") { status = override ? "ready" : "unavailable"; reason = override ? null : "target_unsupported"; }
    else if (!verified) { status = "unavailable"; reason = "dependency_missing"; }
    else { status = "ready"; reason = null; }
    const effectivePath = primary === null ? null : primaryPath ? "primary"
      : binding && (binding.kind === "connected" ? override : verified) ? "specialist" : null;
    const option = localOption(roleId);
    const selectedOptionId = binding === null ? "unassigned"
      : binding.kind === "connected" ? override?.id ?? null : option && binding.modelAssetId === option.binding.modelAssetId && binding.projectorAssetId === option.binding.projectorAssetId ? option.id : null;
    return { binding, status, reason, effectivePath, option, choices, automaticLabel, selectedOptionId };
  };
  // The frozen provider addendum admits image-generation credentials only for
  // extant compatible profiles with the exact OpenRouter base URL, api-key
  // authMode, configured auth and current availability.
  const imageEligible = (profile) => profile?.auth?.configured === true &&
    profile?.baseUrl === "https://openrouter.ai/api/v1" && profile?.authMode === "api-key" &&
    profile?.available !== false;
  const generationOptions = async (projection, identity) => {
    const eligible = (projection.compatible ?? []).filter(imageEligible);
    const options = [];
    for (const profile of [...eligible].sort(byId))
      for (const model of [...(catalogue ?? [])].sort(byId)) {
        const binding = { credentialProfileId: profile.id, imageProviderId: "openrouter", imageModelId: model.id };
        options.push(Object.freeze({ id: sha256(canonical({ v: 1, roleId: "image-generation", binding, profileRevision: profile.revision,
          piGeneration: identity.piGeneration, imageCatalogueArtifactId: identity.imageCatalogueArtifactId })), label: `${profile.name} — ${model.name ?? model.id}`, downloadBytes: 0, binding, profileRevision: profile.revision }));
      }
    return { eligible, options };
  };
  // The acceleration row is a pure projection of the real MIRAGE snapshot
  // shape: desired records plus the committed local execution capture.
  const accelerationProjection = (accel, primary) => {
    if (primary?.kind === "hosted") accel = { records: [], applied: null, managedByProvider: true };
    else if (!primary || (primary.kind === "local" && primary.modelId !== accel?.applied?.candidate?.routerId)) accel = { records: [], applied: null };
    const applied = accel && typeof accel === "object" ? accel.applied ?? null : null;
    const targetKey = applied && typeof applied.targetKey === "string" ? applied.targetKey : null;
    const record = targetKey && accel && Array.isArray(accel.records)
      ? accel.records.find((item) => item?.targetKey === targetKey) ?? null : null;
    const requestedEnabled = record ? record.desired.enabled === true : Boolean(targetKey);
    const appliedEnabled = applied?.execution?.intentReceipt?.owner === "mirage" &&
      applied?.execution?.acceleration?.mechanism === "ngram-simple";
    const disposition = record?.lastDisposition ?? null;
    let state;
    if (accel?.managedByProvider === true) state = "provider_managed";
    else if (accel?.unavailable === true) state = "unavailable";
    else if (!targetKey) state = "unconfigured";
    else if (disposition?.status === "pending" && applied !== null && applied.idle === false) state = "applying";
    else if (disposition?.status === "pending") state = "pending";
    else if (appliedEnabled) state = "automatic_requested";
    else if (disposition?.status === "fallback" || disposition?.status === "unavailable") state = "failed";
    else if (requestedEnabled) state = record?.lastDisposition?.failedRevision != null ? "target_only_fallback" : "pending";
    else state = "disabled";
    return Object.freeze({ targetKey,
      selectionDigest: applied?.selectionDigest ?? null,
      generation: Number.isSafeInteger(applied?.generation) && applied.generation >= 0 ? applied.generation : null,
      revision: Number.isSafeInteger(record?.revision) && record.revision >= 0 ? record.revision : 0,
      requestedEnabled, appliedEnabled, state,
      reason: state === "unconfigured" || state === "target_only_fallback" || state === "unavailable" ? "target_unsupported"
        : state === "failed" ? "operation_failed" : null });
  };
  const rows = async ({ modelIdentity, captured }) => {
    const projection = await providerProfiles.snapshot();
    active();
    if (current().revision !== captured.revision) fail("MIRA_ROLE_STALE");
    const primary = await readPrimary(modelIdentity ?? null);
    active();
    if (current().revision !== captured.revision) fail("MIRA_ROLE_STALE");
    const accel = accelerationProjection(readAcceleration(primary), primary);
    const busy = isJobBusy();
    const result = [];
    const items = await readConnected(retirementSignal);
    const primaryLabel = items.find(item => item.identity === primary?.identity)?.metadata.name || primary?.label;
    result.push(Object.freeze({ id: "primary-conversation", label: "Primary Conversation", binding: null, selectedOptionId: null,
      status: primary ? "ready" : "unavailable", reason: primary ? null : "target_unsupported", options: Object.freeze([]),
      primary: Object.freeze({ identity: primary?.identity ?? null, label: primaryLabel ?? null }) }));
    for (const [roleId, meta] of Object.entries(LOCAL_ROLES)) {
      const row = localRow(captured, roleId, primary, busy, items);
      result.push(Object.freeze({ id: roleId, label: meta.label, automaticLabel: row.automaticLabel, binding: row.binding, selectedOptionId: row.selectedOptionId,
        status: row.status, reason: row.reason,
        options: Object.freeze([Object.freeze({ id: "unassigned", label: "Not configured", downloadBytes: 0 }), ...row.choices.map(publicOption), publicOption(row.option)]),
        effectivePath: row.effectivePath }));
    }
    const generationIdentity = await requireIdentity("MIRA_ROLE_INPUT_INVALID");
    active();
    if (current().revision !== captured.revision) fail("MIRA_ROLE_STALE");
    const { eligible, options } = await generationOptions(projection, generationIdentity);
    const automatic = automaticGeneration(primary, options);
    const saved = captured.bindings["image-generation"];
    const genBinding = saved || automatic?.binding;
    const genProfile = genBinding ? eligible.find((profile) => profile.id === genBinding.credentialProfileId) : undefined;
    const genOption = genBinding ? options.find((option) => option.binding.credentialProfileId === genBinding.credentialProfileId &&
      option.binding.imageModelId === genBinding.imageModelId) : undefined;
    let genStatus, genReason;
    if (busy && genBinding) { genStatus = "busy"; genReason = "resource_busy"; }
    else if (!genBinding) { genStatus = "unassigned"; genReason = null; }
    else if (!genProfile || genProfile.available === false) { genStatus = "unavailable"; genReason = "provider_unavailable"; }
    else if (!genOption) { genStatus = "unavailable"; genReason = "target_unsupported"; }
    else { genStatus = "ready"; genReason = null; }
    result.push(Object.freeze({ id: "image-generation", label: "Image Generation", binding: saved, automaticLabel: automatic?.label,
      selectedOptionId: saved ? (genOption?.id ?? null) : "unassigned", status: genStatus, reason: genReason,
      options: Object.freeze([Object.freeze({ id: "unassigned", label: "Not configured", downloadBytes: 0 }), ...options.map(publicOption)]) }));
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
    const dto = Object.freeze({ version: 1, revision: captured.revision, rows: Object.freeze(result) });
    if (result.some((row) => row.options.length > 4096) || Buffer.byteLength(JSON.stringify(dto)) > 4 * 1024 * 1024) throw new Error("MIRA_ROLE_RESPONSE_TOO_LARGE");
    return dto;
  };
  const snapshot = async ({ modelIdentity = null } = {}) => {
    if (modelIdentity !== null && (typeof modelIdentity !== "string" || !modelIdentity || Buffer.byteLength(modelIdentity, "utf8") > 8192))
      fail("MIRA_ROLE_INPUT_INVALID");
    await reloadQualificationRecords();
    const captured = capture();
    return rows({ modelIdentity, captured });
  };
  const mediaCapabilities = async (identity, signal) => {
    if (identity !== null && (typeof identity !== "string" || !identity || Buffer.byteLength(identity, "utf8") > 8192))
      fail("MIRA_ROLE_INPUT_INVALID");
    await reloadQualificationRecords();
    const captured = capture();
    let primary;
    try { primary = await readPrimary(identity ?? null); } catch { primary = null; }
    signal?.throwIfAborted();
    active();
    if (current().revision !== captured.revision) fail("MIRA_ROLE_STALE");
    const busy = isJobBusy();
    const items = await readConnected(signal);
    signal?.throwIfAborted();
    if (current().revision !== captured.revision) fail("MIRA_ROLE_STALE");
    const image = localRow(captured, "image-understanding", primary, busy, items);
    const asr = localRow(captured, "transcription-asr", primary, busy, items);
    const visionPath = image.effectivePath;
    const audioPath = asr.effectivePath;
    let reason = null;
    if (!primary) reason = "target_unsupported";
    else if (visionPath === null && image.reason) reason = image.reason;
    else if (audioPath === null && asr.reason) reason = asr.reason;
    return Object.freeze({ version: 1, identity: identity ?? null, vision: visionPath !== null, audio: audioPath !== null, visionPath, audioPath, reason });
  };
  const update = async (roleId, body, signal) => {
    active();
    if (mutation || isJobBusy()) fail("SPECIALIST_BUSY");
    if (!ids.has(roleId)) fail("MIRA_ROLE_INPUT_INVALID");
    if (!body || typeof body !== "object" || Object.keys(body).sort().join(",") !== "expectedRevision,optionId" ||
        !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0 ||
        (body.optionId !== "unassigned" && (typeof body.optionId !== "string" || !/^[a-f0-9]{64}$/.test(body.optionId))))
      fail("MIRA_ROLE_INPUT_INVALID");
    const before = current();
    if (before.revision !== body.expectedRevision) fail("MIRA_ROLE_STALE");
    if (before.revision === Number.MAX_SAFE_INTEGER) fail("MIRA_ROLE_STALE");
    // The single mutation slot is reserved synchronously, before any provider
    // snapshot, credential use, model fact/download or filesystem await.
    mutation = true;
    const ownAssert = () => {
      if (!mutation || retired || retirementSignal.aborted) fail("MIRA_ROLE_STALE");
      assertIncarnation();
      const live = current();
      if (live.revision !== before.revision) fail("MIRA_ROLE_STALE");
    };
    const commit = async () => {
      // E19 defect #25 — qualification records are observed at commit time,
      // after the synchronous slot reservation above.
      await reloadQualificationRecords();
      const projection = await providerProfiles.snapshot();
      ownAssert();
      signal?.throwIfAborted();
      let binding, genIdentity = null, localMeta = null;
      if (body.optionId === "unassigned") {
        binding = null;
      } else if (roleId === "image-generation") {
        // The option digest must be re-resolved against the current Pi
        // catalogue identity; drift makes the submitted ID stale.
        genIdentity = await requireIdentity("MIRA_ROLE_STALE");
        ownAssert();
        signal?.throwIfAborted();
        const { eligible, options } = await generationOptions(projection, genIdentity);
        const option = options.find((item) => item.id === body.optionId);
        const profile = option ? eligible.find((item) => item.id === option.binding.credentialProfileId) : undefined;
        // The submitted digest must be the currently selected option's actual
        // digest; arbitrary or stale IDs fail with zero effect.
        if (!option || !profile || profile.available === false) fail("MIRA_ROLE_STALE");
        binding = option.binding;
      } else {
        const option = [localOption(roleId), ...connectedChoices(await readConnected(signal), roleId)].find(item => item.id === body.optionId);
        ownAssert();
        if (!option || option.id !== body.optionId) fail("MIRA_ROLE_STALE");
        binding = option.binding;
      }
      if (JSON.stringify(binding) === JSON.stringify(before.bindings[roleId])) return; // no-op: no acquisition, no write, no revision bump
      let use;
      try {
        if (roleId === "image-generation") {
          if (binding) {
            // The real provider use is retained for this revision until the
            // atomic role write and released in this joined finally.  Save
            // does not resolve image credentials; unassign takes no use.
            use = await providerProfiles.acquireUse(binding.credentialProfileId, profileRevisionFor(projection, binding.credentialProfileId));
            ownAssert();
            signal?.throwIfAborted();
            use.assertCurrent?.();
          }
        } else if (binding?.kind === "local") {
          // Unassigned takes neither qualification acquisition, model
          // download nor provider credential/use; the selected assets
          // provision after the atomic publish below (E19 defect #27).
          localMeta = LOCAL_ROLES[roleId];
        }
        ownAssert();
        if (binding && genIdentity) {
          // Freshness revalidation immediately before the role commit: the Pi
          // catalogue identity must still be the one the submitted option
          // digest bound; a change rejects with no write.
          const fresh = await requireIdentity("MIRA_ROLE_STALE");
          ownAssert();
          signal?.throwIfAborted();
          if (fresh.piGeneration !== genIdentity.piGeneration ||
              fresh.imageCatalogueArtifactId !== genIdentity.imageCatalogueArtifactId)
            fail("MIRA_ROLE_STALE");
        }
        const next = parseRoleState(roleStateBytes({ v: 1, revision: before.revision + 1,
          bindings: { ...before.bindings, [roleId]: binding } }));
        try {
          // Request cancellation and both retirement fences bound the whole
          // pre-commit write; post-rename uncertainty stays truthful.
          await atomicReplaceFile(file, roleStateBytes(next), {
            signal: AbortSignal.any([retirementSignal, retireController.signal, signal]),
          });
        } catch (error) {
          if (error?.atomicFileEffects?.renamed) unavailable = true;
          if (Array.isArray(error?.cleanupErrors) && error.cleanupErrors.length) writeDebt ??= error.cleanupErrors[0];
          throw error;
        }
        ownAssert();
        state = next;
      } finally {
        use?.release();
      }
      // E19 defect #27 — the requested binding publishes atomically first;
      // the selected assets then provision sequentially under the retirement
      // fence, and the applied row stays "dependency_missing" until the
      // files are verified cached.
      if (localMeta && binding) {
        const deferredSignal = AbortSignal.any([retirementSignal, retireController.signal]);
        const provisionWork = (async () => {
          for (const asset of localMeta.assets) {
            if (retired || retirementSignal.aborted) return;
            assertIncarnation();
            const facts = await modelArtifacts.acquire(asset, { provision: true, signal: deferredSignal });
            if (retired || retirementSignal.aborted) return;
            assetFacts.set(asset, { id: facts.id, bytes: facts.bytes, sha256: facts.sha256, cached: true });
          }
        })().catch((error) => { provisioningFailure ??= error; });
        provisioningWork = (provisioningWork ? provisioningWork.catch(() => {}) : Promise.resolve()).then(() => provisionWork);
      }
    };
    // The actual mutation work joins in quiesce; the public snapshot runs only
    // after the mutation slot and every download/use are released.
    const work = (async () => { try { await commit(); } finally { mutation = false; } })();
    mutationWork = work;
    work.finally(() => { if (mutationWork === work) mutationWork = undefined; }).catch(() => {});
    return work.then(() => snapshot());
  };
  const profileRevisionFor = (projection, profileId) => (projection.compatible ?? []).find((item) => item?.id === profileId)?.revision;
  return Object.freeze({
    initialize,
    snapshot,
    capture,
    async resolve(identity, roleIds, signal) {
      const saved = capture();
      if (!identity || roleIds.every(id => saved.bindings[id])) return saved;
      const bindings = {...saved.bindings};
      const items = roleIds.some(id => id !== "image-generation" && !bindings[id]) ? await readConnected(signal) : [];
      for (const id of roleIds) {
        if (bindings[id]) continue;
        if (id === "image-generation") {
          const projection = await providerProfiles.snapshot();
          const {options} = await generationOptions(projection, await requireIdentity("MIRA_ROLE_STALE"));
          bindings[id] = automaticGeneration({identity}, options)?.binding ?? null;
        } else bindings[id] = connectedChoices(items, id).find(option => option.binding.identity === identity)?.binding ?? null;
      }
      assertRevision(saved.revision);
      return { revision:saved.revision, bindings };
    },
    assertRevision,
    update,
    mediaCapabilities,
    qualificationRecords: () => Object.freeze({ image: records.image, asr: records.asr, conversion: records.conversion }),
    imageCatalogue: () => Object.freeze(catalogue ?? []),
    invalidateProvider(profileId) {
      if (typeof profileId !== "string") fail("MIRA_ROLE_INPUT_INVALID");
      current();
    },
    beginRetire() {
      if (!retired) {
        retired = true;
        // The fence reason is constructed, not thrown: beginRetire returns
        // normally and in-flight owners reject through the joined signal.
        retireController.abort(Object.assign(new Error("MIRA_ROLE_STALE"), { code: "MIRA_ROLE_STALE" }));
      }
    },
    async quiesce() {
      const work = mutationWork;
      if (work) await work.catch(() => {});
      const provision = provisioningWork;
      if (provision) await provision.catch(() => {});
      if (mutation) fail("MIRA_ROLE_CLEANUP_DEBT");
      if (writeDebt) fail("MIRA_ROLE_CLEANUP_DEBT");
    },
  });
}
