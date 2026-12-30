import { canonicalPiArtifactId } from "../../shims/pi-payload-loader.mjs";
import { paidImageCredential } from "./media-catalogue.mjs";
import { mediaDestination, mediaProfiles, assertDestination } from "./media-accounts.mjs";
import { advertisedDefaults, createModelSampling } from "./model-sampling.mjs";
import { registerOpenAIConnections, piProviderId } from "./openai-bindings.mjs";
import { createDirectChatGptSession } from "./direct-chatgpt.mjs";
import { createOAuthLogin } from "./oauth-login.mjs";
import { createFixedProviderService } from "./fixed-providers.mjs";
import { createCompatibleProfiles } from "./profiles.mjs";
import { createProviderOperations } from "./operations.mjs";
import { createCompatibleProvider } from "./compatible-provider.mjs";
import { transcribeConnected, observeCompatibleModels } from "./account-models.mjs";
import { projectCompatibleProfile } from "./projection.mjs";
import { readProfileStore, writeProfileStore } from "./profile-store.mjs";
import { profileError } from "./profile-schema.mjs";
import { atomicReplaceFile, syncDirectory } from "../../lib/atomic-file.mjs";
export { createProviderBackup } from "./backup.mjs";

export const descriptor = Object.freeze({
  plugin_id: "provider-profiles", plugin_contract_version: "1.0.0-p4-provider",
  product_contract_refs: ["Product §4 fixed providers", "PA-PROVIDER", "PA-DATA", "PA-MODULE"],
  provides_capabilities: ["hosted-connected-media", "fixed-key-provider-connections", "fixed-provider-oauth-login", "safe-provider-status", "account-model-id-projection", "compatible-profile-intent", "provider-use-admission", "hosted-canonical-target-resolution", "backup-part"],
  requires_capabilities: ["pi-model-runtime", "pi-active-turn-and-retirement", "import-recovery-status"],
  required_pi_api: ["ModelRuntime getProvider/login/logout/getAuth/listCredentials/checkAuth/getProviderAuthStatus/getAvailable/getModels/getModel/refresh/registerNativeProvider/unregisterProvider/completeSimple",
    "native provider getModels/getAllModels", "pi-coding-agent readStoredCredential", "pi-ai getSupportedThinkingLevels/createProvider/envApiKeyAuth/openAICompletionsApi", "controlled extensionFactories"],
  required_vendor_refs: ["Pi1.11.0 artifact" + canonicalPiArtifactId(), "OpenAI7.59.0", "Anthropic0.129.0"],
  allowed_mira_shims: ["S-UI-HOST/1", "S-DIST/1"],
  owned_side_effect_families: ["fixed-account-observation", "provider-operation-admission", "compatible-profile-intent-write", "provider-oauth-operation", "direct-grant-revocation"],
  durable_state_owner: "provider-profiles owns per-model sampling settings, profile intent, disconnect markers, direct installation ID, catalogue and pending direct grant revocation; Pi AuthStorage owns active credentials including pi/auth.json", durable_namespaces: ["last-chatgpt-catalogue-failure.json", "model-sampling.json", "provider-profiles/profiles.json", "pi/auth.json", "pi/chatgpt-installation-id", "pi/chatgpt-catalogue.json", "pi/chatgpt-pending-revocation.json", "pi/openai-disconnected", "pi/anthropic-disconnected"],
  instance_scope: "SINGLETON", cardinality_key: "MIRA_USER_DATA_ROOT_INCARNATION",
  session_binding_mode: "none; all sessions use the shared incarnation ModelRuntime",
  pi_providers_registered: ["mira-compatible-<validated UUIDv4>; exactly current committed profile IDs", "openai; native OAuth only", "openai-prepaid; native API key only"], pi_tools_registered: [], pi_hooks_registered: [],
  browser_surface_contributions: ["provider-profiles-http@1"],
  startup: "controlled factory activates once per Pi generation, restores vendor metadata and retries pending revocation; app activation refreshes configured ChatGPT catalogue in background",
  failure_degraded_behavior: "safe errors; Pi commits never rolled back; failed account observation clears derived IDs except temporary direct failures may restore the same client catalogue with notice",
  shutdown_cleanup: "deny admission, abort and join pending work before runtime release",
  migration_version_law: "profile intent schemaVersion1; no guessed migration; Pi owns auth.json; no external credential import",
  security_trust_class: "controlled-first-party; Pi-managed active credentials; private pending revocation record removed on confirmation; no secret logging"
});

export function createProviderProfiles({ dataRoot, generation, assertIncarnation, invalidateIdle,
  invalidateRoleBindings, hasLocal, localKey, confirmCleanupSettled, fetchFn, openVendorUrl, restoreFocus } = {}) {
  const operations = createProviderOperations({ generation, assertIncarnation, invalidateIdle });
  const direct = createDirectChatGptSession(dataRoot, fetchFn, operations);
  const fixed = createFixedProviderService({ operations, invalidateRoleBindings, fetchFn, direct, dataRoot });
  const compatible = createCompatibleProfiles({ operations, fetchFn,
    readStore: ({ signal }) => readProfileStore({ dataRoot, signal }),
    writeStore: ({ value, signal }) => writeProfileStore({ dataRoot, value, signal, atomicReplaceFile, syncDirectory }),
    createProvider: (args) => createCompatibleProvider({ ...args, readCommitted: () => { operations.assertCurrent(); return args.readCommitted(); } }),
    observeModels: (args) => observeCompatibleModels({ fetchFn, ...args }),
    invalidateRoleBindings, projectProfile: projectCompatibleProfile, confirmCleanupSettled,
  });
  const sampling = createModelSampling({dataRoot, operations, readProfile:compatible.readProfile, hasLocal, localKey});
  const oauth = openVendorUrl === undefined ? undefined : createOAuthLogin({
    providers: { operations, loginDirect: fixed.loginDirect, withOAuthLogin: (signal, run) => fixed.withOAuthLogin(signal, run) }, openVendorUrl, restoreFocus,
  });
  let activated = false, runtimeForTargets = null;
  const isCompatible = (id) => typeof id === "string" && id.startsWith("mira-compatible-");
  const selected = (id) => isCompatible(id) ? compatible : fixed;
  const assertMediaAccount = (id,account) =>
    assertDestination(isCompatible(id) ? compatible.readProfile(id) : {id},account);
  function snapshot({mediaOnly = false} = {}) { return operations.track(Promise.resolve().then(async () => {
    const fixedProfiles = await fixed.snapshot({mediaOnly}); operations.assertCurrent();
    const compatibleProfiles = await compatible.snapshot({mediaOnly}); operations.assertCurrent();
    return Object.freeze({ fixed: fixedProfiles, compatible: compatibleProfiles });
  })); }
  // Reuse only this owner's immutable projection, under its original read fence.
  const mediaReads = new WeakMap();
  async function mediaSnapshot() {
    const read = operations.captureRead();
    const data = await snapshot({mediaOnly:true});
    const inventory = Object.freeze({review:read.version,fixed:mediaProfiles(data.fixed),compatible:mediaProfiles(data.compatible)});
    read.assertCurrent();
    mediaReads.set(inventory, read);
    return inventory;
  }
  async function resolveHostedTarget({ profileId, modelId, signal = operations.signal, inventory }) {
    const valid = value => typeof value === "string" && value.length > 0 && value === value.normalize("NFKC").trim()
      && [...value].length <= 256 && !value.includes("\0");
    if (!valid(profileId) || !valid(modelId) || !runtimeForTargets) throw profileError("PROVIDER_TARGET_UNAVAILABLE", 409);
    signal.throwIfAborted();
    const read = inventory === undefined ? operations.captureRead() : mediaReads.get(inventory);
    if (!read) throw profileError("PROVIDER_TARGET_UNAVAILABLE", 409);
    const runtime = runtimeForTargets;
    const rows = inventory === undefined ? await selected(profileId).snapshot({ signal, mediaOnly:true })
      : isCompatible(profileId) ? inventory.compatible : inventory.fixed;
    read.assertCurrent(); signal.throwIfAborted();
    const profile = rows.find(row => row.id === profileId);
    if (!profile?.available || !(profile.authMode === "none" || profile.auth?.configured)
      || !profile.models.some(row => row.id === modelId)) throw profileError("PROVIDER_TARGET_UNAVAILABLE", 409);
    // R01-D — runtime lookup uses the real configured provider model ID for
    // both catalogs; the returned capture still carries profile revision,
    // generation and currentness, and projectTarget wraps it with the separate
    // canonical MIRA target identity.
    const model = profileId === "openai-chatgpt" ? fixed.directModel(modelId) : runtime.getModel(piProviderId(profileId), modelId);
    if (!model) throw profileError("PROVIDER_TARGET_UNAVAILABLE", 409);
    const revision = profile.revision;
    const current = () => {
      operations.assertCurrent(); signal.throwIfAborted();
      const actualRevision = isCompatible(profileId) ? compatible.readProfile(profileId).revision : fixed.readRevision(profileId);
      if (runtime !== runtimeForTargets || actualRevision !== revision)
        throw profileError("PROVIDER_TARGET_UNAVAILABLE", 409);
    };
    return Object.freeze({ model, profileId, account:mediaDestination(profile), connectionName: profile.name || profileId, revision, generation,
      assertCurrent() { read.assertCurrent(); current(); },
      assertHeld(use) {
        if (!use || use.providerId !== profileId || use.revision !== revision || use.generation !== generation)
          throw profileError("PROVIDER_TARGET_UNAVAILABLE", 409);
        use.assertCurrent(); current();
      },
    });
  }
  async function completeConnected(profileId, modelId, context, options, needsImage, expectedRevision, account) {
    const target = await resolveHostedTarget({profileId, modelId, signal:options.signal});
    if (expectedRevision !== undefined && target.revision !== expectedRevision) throw profileError("PROVIDER_TARGET_UNAVAILABLE", 409);
    if (needsImage && !target.model.input.includes("image")) throw profileError("PROVIDER_TARGET_UNAVAILABLE", 409);
    const use = await selected(profileId).acquireUse(profileId, target.revision);
    try {
      target.assertHeld(use);
      if (needsImage) assertMediaAccount(profileId,account);
      // Pi treats an explicit maxTokens as a replacement for the model limit.
      const bounded = !needsImage && options.maxTokens > target.model.maxTokens
        ? {...options,maxTokens:target.model.maxTokens} : options;
      const result = await runtimeForTargets.completeSimple(target.model, context, bounded);
      target.assertHeld(use);
      return result;
    } finally { use.release(); }
  }
  const mutation = (service, method, args) => service[method](...args);
  return Object.freeze({
    operations, oauth, sampling,
    activate(runtime, signal = operations.signal) {
      operations.assertCurrent();
      if (activated) throw profileError("PROVIDER_ACTIVATION_DUPLICATE", 503);
      activated = true;
      const combined = AbortSignal.any([operations.signal, signal]);
      return operations.track(Promise.resolve().then(async () => {
        registerOpenAIConnections(runtime);
        await fixed.activate(runtime, combined); combined.throwIfAborted(); operations.assertCurrent();
        await compatible.activate(runtime, combined);
        await sampling.load();
        combined.throwIfAborted(); operations.assertCurrent(); runtimeForTargets = runtime;
      }));
    },
    snapshot, mediaSnapshot, resolveHostedTarget, refreshAtStartup: fixed.refreshAtStartup,
    async transcribe(profileId, modelId, form, signal, read, account) {
      // Audio-only models are not chat targets. Admit from the current
      // media inventory instead of manufacturing a chat context window.
      const inventory=await mediaSnapshot();
      const profile=(isCompatible(profileId)?inventory.compatible:inventory.fixed).find(p=>p.id===profileId);
      if (!profile?.available || !profile.auth?.configured ||
          !profile.models.some(row=>row.id===modelId && row.transcription)) throw profileError("PROVIDER_TARGET_UNAVAILABLE",409);
      const use=selected(profileId).acquireUse(profileId,profile.revision);
      try {
        use.assertCurrent();assertMediaAccount(profileId,account);
        const combined=signal ? AbortSignal.any([use.signal,signal]) : use.signal;
        const result=await transcribeConnected(runtimeForTargets,profile,modelId,form,combined,read,fetchFn);
        use.assertCurrent();return result;
      } finally { use.release(); }
    },
    assertMediaAccount,
    completeImage: (profile,model,context,options,account) => completeConnected(profile,model,context,options,true,undefined,account),
    completeText: (profile,model,context,options,revision) => completeConnected(profile,model,context,options,false,revision),
    create: (body, options) => mutation(compatible, "create", [body, options]),
    edit: (id, body, options) => mutation(compatible, "edit", [id, body, options]),
    samplingDefaults: (id, model, options) => compatible.samplingDefaults(id, model, options).then(advertisedDefaults),
    listChoices: (id, options) => compatible.listChoices(id, options),
    chooseModel: (id, body, options) => compatible.chooseModel(id, body, options),
    setConnected: (id, connected, options) => mutation(compatible, "setConnected", [id, connected, options]),
    remove: (id, options) => mutation(compatible, "remove", [id, options]),
    replaceModels(id, body, options) {
      if (!isCompatible(id)) throw profileError("PROVIDER_METHOD_NOT_ALLOWED", 405);
      return mutation(compatible, "replaceModels", [id, body, options]);
    },
    reconnectEnvironment: (id, options) => fixed.reconnectEnvironment(id, options),
    connect: (id, key, options) => mutation(selected(id), "connect", [id, key, options]),
    disconnect: (id, options) => mutation(selected(id), "disconnect", [id, options]),
    refresh: (id, options) => mutation(selected(id), "refresh", [id, options]),
    acquireUse: (id, revision) => selected(id).acquireUse(id, revision),
    readRevision: (id) => isCompatible(id) ? compatible.readProfile(id).revision : fixed.readRevision(id),
    readProfile: (id) => compatible.readProfile(id),
    resolveImageCredentialBinding: (request) => request.profileId==="openai" ? paidImageCredential(runtimeForTargets,fixed,request) : compatible.resolveImageCredentialBinding(request),
    readCleanupDebt: () => compatible.readCleanupDebt(),
    reconcile: (options) => mutation(compatible, "reconcile", [options]),
    withOAuthLogin: (signal, runPublicLogin) => fixed.withOAuthLogin(signal, runPublicLogin),
    retireRuntime() { operations.retire(); fixed.retireRuntime(); },
    quiesce: () => compatible.quiesce(),
  });
}
export function providerProfilesFactory(service, runtime, signal) {
  return async () => service.activate(runtime, signal);
}
