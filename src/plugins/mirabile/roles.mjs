import { roleRows } from "./role-rows.mjs";
import { accelerationProjection } from "./acceleration-projection.mjs";
import { validGroup, destinationChanged, holdChoices, temporaryHelpers } from "./helper-candidates.mjs";
import { imageAccount, accountImages } from "../../lib/image-routes.mjs";
import { decodeTargetIdentity } from "../../lib/model-target-identity.mjs";
import { readCheckedFile } from "../../lib/checked-read.mjs";
import { mediaInputs, connectedChoices, automaticGeneration, automaticInput, inputRow } from "./connected-models.mjs";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicReplaceFile } from "../../lib/atomic-file.mjs";
import { parseAuxiliaryRecord } from "./qualification-record.mjs";
import { preferredHelpers, saveRoleChoices, emptyRoleState, parseRoleState, roleStateBytes } from "./role-state.mjs";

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
      state = parseRoleState(await readCheckedFile(file, entry));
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
  const temporary = temporaryHelpers();
  const capture = identity => {
    const {revision,bindings} = temporary.overlay(current(), identity);
    return Object.freeze({revision,bindings:Object.freeze({...bindings})});
  };
  const withHelpers = (captured,primary,items) => {
    const bindings = {...captured.bindings};
    for (const [id,choice] of Object.entries(preferredHelpers(current(),primary?.identity))) {
      if (!choice || bindings[id] || id === "image-understanding" && primary.imageCapable) continue;
      if (id === "image-generation" || !automaticInput(connectedChoices(items,id),id,primary)) bindings[id] = choice;
    }
    return {revision:captured.revision,bindings};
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
  const localRow = (role, roleId, primary, busy, items) => inputRow({
    roleId, primary, busy, items, binding:role.bindings[roleId], option:localOption(roleId),
    verified:LOCAL_ROLES[roleId].assets.every(asset => assetFacts.get(asset)?.cached === true)
  });
  const imageEligible = profile => profile?.auth?.configured === true &&
    profile.available === true && !!imageAccount(profile);
  const generationOptions = async (projection, identity) => {
    const eligible = [...projection.fixed ?? [],...projection.compatible ?? []].filter(imageEligible);
    const options = [];
    for (const profile of [...eligible].sort(byId))
      for (const model of accountImages(profile,catalogue ?? []).sort(byId)) {
        const binding = { ...(profile.account ? {account:profile.account} : {}), credentialProfileId: profile.id, imageProviderId: model.provider, imageModelId: model.id };
        options.push(Object.freeze({ id: sha256(canonical({ v: 1, roleId: "image-generation", binding, profileRevision: profile.revision,
          piGeneration: identity.piGeneration, imageCatalogueArtifactId: identity.imageCatalogueArtifactId })), label: `${profile.name ?? profile.id} — ${model.name ?? model.id}`, downloadBytes: 0, binding, profileRevision: profile.revision }));
      }
    return { eligible, options };
  };
  const readMedia = async (signal, inventory) => {
    const read=providerProfiles.captureRead?.();
    inventory ??= await providerProfiles.snapshot();
    const items=await readConnected(signal,inventory);
    read?.assertCurrent();
    return mediaInputs(items,inventory);
  };
  const rows = async ({modelIdentity,captured,signal = retirementSignal}) => {
    const read = providerProfiles.captureRead?.();
    const projection = await providerProfiles.snapshot();
    active();
    if (current().revision !== captured.revision) fail("MIRA_ROLE_STALE");
    const primary = await readPrimary(modelIdentity ?? null,projection);
    const items = await readMedia(signal,projection);
    read?.assertCurrent();
    const generation = await generationOptions(projection,await requireIdentity("MIRA_ROLE_INPUT_INVALID"));
    signal.throwIfAborted();
    read?.assertCurrent();
    active();
    if (current().revision !== captured.revision) fail("MIRA_ROLE_STALE");
    return roleRows({modelIdentity,captured:withHelpers(captured,primary,items),projection,primary,items,generation,localRow,LOCAL_ROLES,
      accel:accelerationProjection(readAcceleration(primary),primary),busy:isJobBusy()});
  };
  const snapshot = async ({ modelIdentity = null } = {}) => {
    if (modelIdentity !== null && (typeof modelIdentity !== "string" || !modelIdentity || Buffer.byteLength(modelIdentity, "utf8") > 8192))
      fail("MIRA_ROLE_INPUT_INVALID");
    await reloadQualificationRecords();
    const captured = capture(modelIdentity);
    return (await rows({ modelIdentity, captured })).dto;
  };
  const mediaCapabilities = async (identity, signal) => {
    if (identity !== null && (typeof identity !== "string" || !identity || Buffer.byteLength(identity, "utf8") > 8192))
      fail("MIRA_ROLE_INPUT_INVALID");
    await reloadQualificationRecords();
    const captured = capture(identity);
    let primary;
    try { primary = await readPrimary(identity ?? null); } catch { primary = null; }
    signal?.throwIfAborted();
    active();
    if (current().revision !== captured.revision) fail("MIRA_ROLE_STALE");
    const busy = isJobBusy();
    const items = await readMedia(signal);
    signal?.throwIfAborted();
    if (current().revision !== captured.revision) fail("MIRA_ROLE_STALE");
    const effective = withHelpers(captured,primary,items);
    const image = localRow(effective, "image-understanding", primary, busy, items);
    const asr = localRow(effective, "transcription-asr", primary, busy, items);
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
    const grouped = roleId === "helpers";
    if (grouped) {
      if (!validGroup(body, ids)) fail("MIRA_ROLE_INPUT_INVALID");
    } else {
      if (!ids.has(roleId)) fail("MIRA_ROLE_INPUT_INVALID");
      const scoped = body && Object.hasOwn(body,"modelIdentity");
      if (!body || typeof body !== "object" || (scoped && !decodeTargetIdentity(body.modelIdentity)) ||
          Object.keys(body).sort().join(",") !== (scoped ? "expectedRevision,modelIdentity,optionId" : "expectedRevision,optionId") ||
          !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0 ||
          (body.optionId !== "unassigned" && (typeof body.optionId !== "string" || !/^[a-f0-9]{64}$/.test(body.optionId))))
        fail("MIRA_ROLE_INPUT_INVALID");
    }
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
      const projection = grouped ? null : await providerProfiles.snapshot();
      ownAssert();
      signal?.throwIfAborted();
      let binding, genIdentity = null, localMeta = null;
      if (grouped) binding = null;
      else if (body.optionId === "unassigned") {
        binding = null;
      } else if (roleId === "image-generation") {
        // Re-resolve against the current Pi catalogue identity.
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
        const option = [localOption(roleId), ...connectedChoices(await readMedia(signal,projection), roleId)].find(item => item.id === body.optionId);
        ownAssert();
        if (!option || option.id !== body.optionId) fail("MIRA_ROLE_STALE");
        binding = option.binding;
      }
      const previous = before.bindings[roleId] ?? preferredHelpers(before,body.modelIdentity)[roleId] ?? null;
      if (!grouped && (destinationChanged(previous,binding) ||
          temporary.changed(body.modelIdentity,roleId,binding))) fail("MIRA_ROLE_STALE");
      const clearing = !binding && (body.modelIdentity ? previous : Object.values(before.scoped ?? {}).some(row=>row[roleId]));
      if (!grouped && !clearing && !temporary.has(roleId) && JSON.stringify(binding) === JSON.stringify(before.bindings[roleId])) return; // no-op: no acquisition, no write, no revision bump
      let use;
      try {
        if (grouped) {
          use = await holdChoices(body, () => rows({modelIdentity:body.modelIdentity,captured:capture(body.modelIdentity),signal}),
            (id,revision) => providerProfiles.acquireUse(id,revision), ownAssert);
        } else if (roleId === "image-generation") {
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
        const {saved,session} = grouped ? temporary.split(use,body) : {saved:{[roleId]:binding},session:{}};
        if (!Object.keys(saved).length) {
          signal.throwIfAborted();
          temporary.apply(body.modelIdentity,session);
          state = Object.freeze({...before,revision:before.revision+1});
          return;
        }
        const next = saveRoleChoices(before,saved,body,grouped,use?.renewal);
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
        temporary.remove(Object.keys(saved),(grouped || !binding) && decodeTargetIdentity(body.modelIdentity)?.k === "l" ? body.modelIdentity : null);
        if (Object.keys(session).length) temporary.apply(body.modelIdentity,session);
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
    return work.then(() => grouped ? {revision:before.revision+1} : snapshot());
  };
  const profileRevisionFor = (projection, profileId) => [...projection.fixed ?? [],...projection.compatible ?? []].find((item) => item?.id === profileId)?.revision;
  return Object.freeze({
    initialize,
    snapshot,
    capture,
    async resolve(identity, roleIds, signal) {
      const saved = capture(identity);
      if (!identity || roleIds.every(id => saved.bindings[id])) return saved;
      const items = roleIds.some(id => id !== "image-generation" && !saved.bindings[id]) ? await readMedia(signal) : [];
      const primary = preferredHelpers(current(),identity)["image-understanding"] && roleIds.includes("image-understanding")
        ? await readPrimary(identity) : {identity};
      const {bindings} = withHelpers(saved,primary,items);
      for (const id of roleIds) {
        if (bindings[id]) continue;
        if (id === "image-generation") {
          const projection = await providerProfiles.snapshot();
          const {options} = await generationOptions(projection, await requireIdentity("MIRA_ROLE_STALE"));
          bindings[id] = automaticGeneration({identity}, options)?.binding ?? null;
        } else bindings[id] = automaticInput(connectedChoices(items, id), id, {identity})?.binding ?? null;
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
