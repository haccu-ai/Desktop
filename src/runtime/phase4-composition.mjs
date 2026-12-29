import {recoverPrivateStages} from "../lib/private-stage.mjs";
import {runApprovedPackage} from "../shims/pi-package-process.mjs";
import {createPackageAdmission,createPackageActivation} from "../plugins/pi-packages/index.mjs";
import { createMcpConnections } from "../plugins/mcp-connections/index.mjs";
import { createDelegation } from "../lib/local-delegation.mjs";
import { createCodeSeam } from "../plugins/codeseam/index.mjs";
import { managedOwners } from "../plugins/conversation-product/managed-owners.mjs";
import { restoreLoginFocus } from "../shims/login-focus.mjs";
import { decodeGeometry } from "../shims/app-shell.mjs";
import {generateReport} from "../plugins/projects-rag/report.mjs";
import { decodeTargetIdentity } from "../lib/model-target-identity.mjs";
import { connectedTargetProjection } from "../lib/target-projection.mjs";
import { createWebToolRequest } from '../services/web/tool-request.mjs';
// src/runtime/phase4-composition.mjs — X01 fixed application composition.
// One explicit function wiring the named owners; not a plugin loader or
// registry. Late-bound callbacks throw MIRA_COMPOSITION_NOT_BOUND until bound.
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { MIN_ANSWER_TOKENS, clampThinkingBudgetToAnswerRoom, thinkingBudgetForLevel } from "@earendil-works/pi-ai/api/simple-options";
import { clampThinkingLevel, validateToolArguments } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { imageProviders } from "../plugins/provider-profiles/image-providers.mjs";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { convertToLlm, estimateTokens } from "@earendil-works/pi-coding-agent";
import { createHostShield, createHostShieldBackup } from "../plugins/host-shield/index.mjs";
import { createProjectsRag } from "../plugins/projects-rag/index.mjs";
import { createMiracleService, createMiracleBackup } from "../plugins/miracle/index.mjs";
import { createMirage, createMirageBackup } from "../plugins/mirage/index.mjs";
import { createImportRecovery } from "../plugins/chat-import/ledger.mjs";
import { createChatImport } from "../plugins/chat-import/index.mjs";
import { createMirabile, createMirabileBackup } from "../plugins/mirabile/index.mjs";
import { createProviderProfiles, createProviderBackup } from "../plugins/provider-profiles/index.mjs";
import { createConversationProduct, createConversationBackup } from "../plugins/conversation-product/index.mjs";
import { createLocalRuntimeBackup } from "../plugins/local-runtime/index.mjs";
import { applyPendingParts } from "../lib/backup-pending.mjs";
import { fileBackupPart } from "../lib/backup-files.mjs";
import { createImportDesktop } from "../shims/import-desktop.mjs";
import { GUIDE_ADDRESSES, createImportGuide } from "./chat-import-guide.mjs";
import { createHostUiActions } from "../shims/host-shield-http.mjs";
import { createModelArtifacts } from "../shims/model-artifacts.mjs";
import { createFileActionAdapter } from "./file-action-adapter.mjs";
import { createNativeFiles } from "../shims/native-files.mjs";
import { createStreamContinuity } from "../shims/stream-continuity.mjs";

const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const isString = (value) => typeof value === "string" && value.length > 0;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createPhase4Composition({ repoRoot, dataRoot, app, artifacts, incarnationId, signal, llamaArtifact, ffmpegArtifact, loadWindowsShare, loadWindowsDialog, loadWindowsUrlHost, loadWindowsImportDesktop } = {}) {
  if (!isString(repoRoot) || !isAbsolute(repoRoot) || !isString(dataRoot) || !isAbsolute(dataRoot) || !isString(incarnationId) || !UUID.test(incarnationId) || !(signal instanceof AbortSignal) || !app || !app.lease || !isString(app.legacyDigest) || !/^[0-9a-f]{64}$/.test(app.legacyDigest)
    || !artifacts?.pi || !artifacts?.llama || !artifacts?.documents || !artifacts?.paths || !llamaArtifact || !ffmpegArtifact || process.version !== "v22.24.0" || !isAbsolute(process.execPath) || typeof process.getuid !== "function" || !Number.isSafeInteger(process.getuid())) fail("MIRA_COMPOSITION_ORDER_INVALID");
  // R27 F13 — every composition-owned path derives from the acquired
  // incarnation's canonical root, captured before controlRoots or any owner
  // construction; the caller's alias spelling is never re-realpathed here.
  if (!isString(app.dataRoot) || !isAbsolute(app.dataRoot)) fail("MIRA_COMPOSITION_ORDER_INVALID");
  dataRoot = app.dataRoot;
  const uid = process.getuid();
  // X10 — single identity: capture the exact lease right after acquire; the only incarnation fence every owner shares.
  const lease = app.lease;
  const assertIncarnation = (expected = incarnationId) => {
    if (expected !== incarnationId || app.acquired !== true || app.lease !== lease) fail("MIRA_INCARNATION_STALE");
  };
  const retirementSignal = app.signalController.signal;
  const controlRoots = [];
  for (const path of [repoRoot, dataRoot, artifacts.paths.modelCacheRoot ? dirname(dirname(artifacts.paths.modelCacheRoot)) : "", `/tmp/mira-model-aliases-${uid}-${app.legacyDigest}`, artifacts.pi.root, artifacts.llama.root, artifacts.documents.root, artifacts.downloader?.root ?? ""].filter(Boolean)) {
    if (controlRoots.includes(path) || !isAbsolute(path) || path === "/" || !existsSync(path)) fail("MIRA_COMPOSITION_ORDER_INVALID");
    controlRoots.push(path);
  }
  // E07 native file actions: root-owned closed action views for the shims.
  const vendorLoginAction = Object.freeze({ kind: "vendor-login", signal: retirementSignal, assertCurrent: assertIncarnation, markCleanupDebt: () => {} });
  let workspaceExecutor,workspaceUi;
  const delegation = createDelegation({dataRoot,getLocal:()=>local,getPi:()=>pi});
  const codeSeam = createCodeSeam({dataRoot,delegation, executeWorkspace:(...args)=>workspaceExecutor(...args), getLocal:()=>local, getPi:()=>pi,
    completeReview:completeText,
    resolveParent:ref=>requireOwner("conversationProduct").resolveHostRun(ref)});
  let projectsRag, chatImport, importGuide;
  const { assertFileAction, writer, bindSelectedDestination, resolveDesktopArtifact, extendArtifactHandoff } = createFileActionAdapter({ dataRoot, controlRoots,
    getProjectsRag: () => projectsRag, getChatImport: () => chatImport, getImportGuide: () => importGuide });
  const nativeFiles = createNativeFiles({ appProcess: app, platform: loadWindowsUrlHost ? "wsl" : "linux", writer, bindSelectedDestination, resolveDesktopArtifact, assertFileAction, loadWindowsImportDesktop, loadWindowsShare, loadWindowsDialog, loadWindowsUrlHost, extendArtifactHandoff });
  const admission=createPackageAdmission({dataRoot,repoRoot,controlRoots,runHost:(job,request)=>{
    assertIncarnation(incarnationId);
    return runApprovedPackage(app,job,request);
  }});
  const piPackages=createPackageActivation({admission,chooseDirectory:nativeFiles.chooseDirectory});
  const mcpConnections=createMcpConnections({dataRoot,version:"1.0.0",
    openUrl:(url,signal)=>nativeFiles.openUrl({action:vendorLoginAction,url,signal})});
  const toolConnections=Object.freeze({
    reserved:mcpConnections.reserved,
    owns:id=>piPackages.owns(id)!==mcpConnections.owns(id),
    discover:(id,signal)=>piPackages.owns(id)?piPackages.discover(id):mcpConnections.discover(id,signal),
    bindings:()=>[...mcpConnections.bindings(),...piPackages.bindings()],
    async list(){
      const saved=await mcpConnections.list(),active=piPackages.relays();
      return {revision:active.revision?saved.revision+"-"+active.revision:saved.revision,
        servers:[...saved.servers,...active.servers]};
    }
  });
  if (nativeFiles.privateRuntimeRoot) controlRoots.push(nativeFiles.privateRuntimeRoot);
  const piHelpers = Object.freeze({ MIN_ANSWER_TOKENS, clampThinkingLevel, thinkingBudgetForLevel, clampThinkingBudgetToAnswerRoom, validateToolArguments, convertToLlm, estimateTokens });
  const imageProvider = imageProviders({openrouter:openrouterProvider()});
  const streamImage = ({ model, context, options }) => streamSimple(model, context, options).result();
  let pi = null, router = null, local = null, providerService = null, providerGeneration = 0, mirage = null, mirabile = null, conversationProduct = null;
  let prepared = false, bound = false, initialized = false, initializedPromise = null, activated = false, retired = false;
  // R22 U6 — per-owner quiescence classification, recorded by quiesce() before
  // the aggregate verdict so the root can gate the narrow replay cleanup on
  // the projects owner's own settlement while incarnation authority is held.
  let quiescence = null, readerDrain;
  const ownerGetters = { providerProfiles: () => providerService, localRuntime: () => local, conversationProduct: () => conversationProduct, miracle: () => miracle, projectsRag: () => projectsRag, hostShield: () => hostShield, mirabile: () => mirabile, mirage: () => mirage };
  const requireOwner = (name) => { const handle = ownerGetters[name](); if (!handle) fail("MIRA_COMPOSITION_NOT_BOUND"); return handle; };
  const requireRouter = () => { if (!router) fail("MIRA_COMPOSITION_NOT_BOUND"); return router; };
  const miracle = createMiracleService({ dataRoot, incarnation: incarnationId, assertIncarnation, retirementSignal, piHelpers,
    logger: (record) => { try { process.stderr.write(`MIRA_DIAGNOSTIC code=${record.code} durationMs=${record.durationMs}\n`); } catch { /* the logger is isolated from owner failures */ } },
    onInvalidatePrepared: () => requireOwner("conversationProduct").invalidatePrepared("context_preferences_changed"),
    recordContextReceipt: (receipt) => requireOwner("conversationProduct").recordContextReceipt(receipt) });
  const uiActions = createHostUiActions({ assertIncarnation });
  const hostShield = createHostShield({ dataRoot, incarnation: incarnationId, assertIncarnation, retirementSignal, assertUiAction: uiActions.consume, controlRoots,
    workspace: codeSeam.withWorkspace, bindWorkspace:(execute,ui)=>{workspaceExecutor=execute;workspaceUi=ui;},
    resolveHostRun: (ref) => requireOwner("conversationProduct").resolveHostRun(ref),
    chooseDirectory: options => nativeFiles.chooseDirectory({...options,readOnly:false}), reconcileFolders: nativeFiles.reconcileFolders,
    runHostCommand: (ticket, options) => app.runHostCommand(ticket, options) });
  let modelArtifacts;
  if (artifacts.downloader && artifacts.paths.modelCacheRoot) try { modelArtifacts = createModelArtifacts({ cacheRoot: artifacts.paths.modelCacheRoot, config: JSON.parse(readFileSync(join(repoRoot, "config", "model-downloads.json"), "utf8")), downloader: artifacts.downloader, appProcess: app }); } catch { fail("MIRA_COMPOSITION_ORDER_INVALID"); }
  projectsRag = createProjectsRag({ dataRoot, repoRoot, incarnation: incarnationId, assertIncarnation, retirementSignal,
    verifiedDocuments: artifacts.documents, nodePath: process.execPath,
    readLocalTargets: () => local?.selection?.modelTargets()?.modelTargets?.items ?? [],
    privateTools: (request, options) => requireRouter().toolRequest(request, { signal: options?.signal ?? request.signal }),
    readPrivateTools: (options) => requireRouter().json("/tools", options),
    acquireEmbedding: (request, signal) => requireOwner("localRuntime").acquireEmbedding(request, signal),
    // R01-B — the bound local auxiliary owner parses and registers the record;
    // MIRABILE remains only the schema/evaluation provider behind that binding.
    parseAuxiliaryQualification: (bytes) => requireOwner("localRuntime").auxiliary.parseQualification(bytes),
    modelArtifacts, nativeFiles,
    resolveRun: (ref) => requireOwner("conversationProduct").resolveProjectRun(ref),
    resolveSpecialistOperation: (operationId, options) => requireOwner("mirabile").resolveArtifactOperation(operationId, options),
    assertSpecialistArtifact: (operationId, id) => requireOwner("mirabile").assertArtifactForOperation(operationId, id),
    // Retirement has already fenced every submission. A draining Projects write
    // must not call the retired owner after publication. Live errors still propagate.
    invalidateContributions: (change) => { if (!retired) requireOwner("conversationProduct").invalidateProjectContributions(change); } });
  // The importer reaches Projects only through its import writer and takes its
  // archive readers from Projects, so no plugin is imported across plugins.
  // Each owner's backup part, and the window layout the app shell keeps (O3).
  const startupFailures = new Map();
  const backupContext = Object.freeze({ dataRoot, readImportRecovery: createImportRecovery(dataRoot) });
  const backupParts = Object.freeze({ "conversation-product": createConversationBackup({ ...backupContext,
    publishSessions: (ids, publish) => requireOwner("conversationProduct").publishSessions(ids, publish) }), "projects-rag": projectsRag.backup, "provider-profiles": createProviderBackup(backupContext),
    mirabile: createMirabileBackup(backupContext), miracle: createMiracleBackup(backupContext), mirage: createMirageBackup(backupContext), "local-runtime": createLocalRuntimeBackup({ ...backupContext, runFacts: typeof app.runCycleAModelFacts === "function" ? (args, options) => app.runCycleAModelFacts(args, options) : undefined }),
    "host-shield": createHostShieldBackup(backupContext),
    "app-shell": fileBackupPart({ ...backupContext, owner: "app-shell", items: async () => [{ kind: "computer", id: "window", labelKey: "backup.window", files: ["browser-window.json"],
      validate: ({ updatedAt, ...bounds }) => typeof updatedAt === "string" && Boolean(updatedAt) && Boolean(decodeGeometry(bounds)) }] }) });
  const backupAction = Object.freeze({ ...vendorLoginAction, kind: "backup-export" });
  const saveBackup = ({ jobId, fileName, signal }) => nativeFiles.saveArtifact({ action: backupAction, artifactId: jobId, fileName, signal });
  // The import's desktop needs and guide links (D18, D19): the Windows script only when MIRA runs on Windows.
  const importDesktop = createImportDesktop({ repoRoot, appProcess: app, loadWindowsDesktop: loadWindowsImportDesktop ?? null, addresses: [GUIDE_ADDRESSES.extension] });
  const guideAction = Object.freeze({ ...vendorLoginAction, kind: "chat-import-guide" });
  importGuide = createImportGuide({ openUrl: (url, signal) => nativeFiles.openUrl({ action: guideAction, url, signal }), importDesktop });
  chatImport = createChatImport({ dataRoot, fetchFn: fetch, windowsHome:process.env.MIRA_WINDOWS_USER_HOME, listWindowsPrograms:nativeFiles.listWindowsPrograms, chooseDirectory:nativeFiles.chooseDirectory, projects: projectsRag.importWriter, resolvePublic: projectsRag.archiveDependencies, startupFailures,
    extractAttachment: (...args) => projectsRag.exports.extractAttachment(...args), backupParts, saveBackup, portableCoding:codeSeam.portable,
    openImportGuide: importGuide.openImportGuide, mapSetup: importGuide.mapSetup, importDesktop });
  // R01-F — exact Role target projection. A null identity is the explicit
  // unconfigured projection (never a local default); a non-null identity
  // resolves ONLY through the canonical conversation-product target projection
  // and label/media facts derive from that current object. Unknown/stale/
  // unavailable explicit targets propagate the canonical target-unavailable
  // error so role-http normalizes it to MIRA_ROLE_STALE 409 (never a 200 row).
  // Both report generation and an explicitly selected reviewer use the
  // same one-shot Pi path, without chat context, model switching or tools.
  function completeText(identity,context,options,revision){
    return routeMedia(identity,
      () => local.withTargetUse({identity},options.signal,facts => streamImage({model:facts.model,context,options:{...options,signal:facts.signal,apiKey:requireRouter().bearer}})),
      (profile,model) => providerService.completeText(profile,model,context,options,revision));
  }
  function routeMedia(identity, localRun, hostedRun) {
    const target = decodeTargetIdentity(identity);
    if (!target) throw new Error("MIRA_ROLE_UNAVAILABLE");
    return target.k === "l" ? localRun() : hostedRun(target.p, target.m);
  }
  let targets;
  const readPrimary = async (identity, inventory) => {
    if (identity === null || identity === undefined) return null;
    let projected;
    try {
      projected = await targets.projectTarget(identity, undefined, inventory);
    } catch (error) {
      if (error?.code === "PROVIDER_TARGET_UNAVAILABLE" || error?.code === "MIRA_LOCAL_TARGET_UNAVAILABLE" || error?.code === "MIRA_TARGET_IDENTITY_INVALID")
        throw Object.assign(new Error("PROVIDER_TARGET_UNAVAILABLE"), { code: "PROVIDER_TARGET_UNAVAILABLE", status: 409 });
      throw error;
    }
    if (!projected) throw Object.assign(new Error("PROVIDER_TARGET_UNAVAILABLE"), { code: "PROVIDER_TARGET_UNAVAILABLE", status: 409 });
    // G2-R3 — recheck target currentness after the awaited projection.
    try { projected.assertCurrent?.(); }
    catch { throw Object.assign(new Error("PROVIDER_TARGET_UNAVAILABLE"), { code: "PROVIDER_TARGET_UNAVAILABLE", status: 409 }); }
    return Object.freeze({ identity, account:projected.account, label: projected.model.name, kind: projected.kind, modelId: projected.model.id, imageCapable: (projected.model.input ?? []).includes("image") === true });
  };
  const continuity = createStreamContinuity();
  const providerFactory = ({ generation } = {}) => {
    if (retired || !Number.isSafeInteger(generation) || generation < 1) fail("MIRA_COMPOSITION_ORDER_INVALID");
    if (providerService && providerGeneration === generation) return providerService;
    providerGeneration = generation;
    providerService = createProviderProfiles({ dataRoot, generation,
      hasLocal: async id => Boolean(await local.selection.rememberedModels.find(id) ?? await local.library.find(id)),
      localKey: model => {
        const ready = local.selection.modelTargets();
        if (ready.model.state === "ready" && ready.modelTargets.items[0]?.metadata.id === model.id)
          return ready.modelTargets.items[0].metadata.rememberedId;
      },
      assertIncarnation: (expected) => { if (expected !== generation || (pi && pi.generation !== generation)) fail("MIRA_COMPOSITION_ORDER_INVALID"); assertIncarnation(); },
      invalidateIdle: (providerId) => requireOwner("conversationProduct").invalidateProvider(providerId),
      invalidateRoleBindings: (providerId) => { requireOwner("mirabile").invalidateProvider(providerId); },
      fetchFn: fetch,
      openVendorUrl: (url, options) => nativeFiles.openUrl({ action: vendorLoginAction, url, loginId: options?.loginId, signal: options?.signal, onRetire: options?.onRetire }),
      restoreFocus: (signal, attempt) => restoreLoginFocus(app, loadWindowsUrlHost, signal, attempt) });
    return providerService;
  };
  const prepare = async () => {
    if (retired || prepared) fail("MIRA_COMPOSITION_ORDER_INVALID");
    if (process.version !== "v22.24.0" || !isAbsolute(process.execPath)) fail("MIRA_COMPOSITION_NODE_INVALID");
    // O28: settings a backup restore set aside go in place before any owner reads
    // its state; a part that cannot apply keeps them for the next start.
    await recoverPrivateStages(dataRoot, signal);
    await applyPendingParts(dataRoot, backupParts, signal, startupFailures);
    const mcp = await projectsRag.prepareMcpConfiguration({ nodePath: process.execPath, repoRoot, parentEnvironmentKeys: app.captureLaunchEnvironment() });
    await app.setMcpConfiguration(mcp.path);
    prepared = true;
  };
  const bindRuntime = ({ pi: piOwner, local: localOwner, router: routerClient } = {}) => {
    if (retired || bound || !piOwner || !localOwner || !routerClient || typeof piOwner.start !== "function" || typeof localOwner.quiesce !== "function" || typeof localOwner.acquireEmbedding !== "function") fail("MIRA_COMPOSITION_ORDER_INVALID");
    pi = piOwner; local = localOwner; router = routerClient; bound = true;
  };
  const initializeOwners = async () => {
    if (retired) fail("MIRA_COMPOSITION_ORDER_INVALID");
    if (initialized) return Promise.resolve();
    if (initializedPromise) return initializedPromise;
    if (!bound) fail("MIRA_COMPOSITION_ORDER_INVALID");
    // The E08 Pi owner invokes the factory during start(); the R2 owner does not, so the root ensures the one service exists.
    if (!providerService) providerFactory({ generation: pi.generation });
    initializedPromise = (async () => {
      targets = connectedTargetProjection(local, providerService);
      mirage = createMirage({ dataRoot, incarnation: incarnationId, assertIncarnation, retirementSignal, localRuntime: local,
        qualificationRoot: join(repoRoot, "src", "plugins", "mirage", "qualifications"),
        bindExecutionQualification: (resolve) => local.bindExecutionQualification(resolve), readExecutionBasis: local.readExecutionBasis });
      mirabile = createMirabile({ dataRoot, incarnation: incarnationId, assertIncarnation, retirementSignal,
        qualificationRoot: join(repoRoot, "src", "plugins", "mirabile", "qualifications"),
        modelArtifacts, providerProfiles: {assertMediaAccount:providerService.assertMediaAccount,snapshot:providerService.mediaSnapshot, captureRead:() => providerService.operations.captureRead(), acquireUse:providerService.acquireUse,
          readRevision:providerService.readRevision, resolveImageCredentialBinding:providerService.resolveImageCredentialBinding},
        localRuntime: {auxiliary:local.auxiliary},
        startAuxiliary: (spec, auxiliarySignal) => app.startAuxiliary(spec, auxiliarySignal),
        readConnected: async (signal, inventory) => {
          const read = providerService.operations.captureRead();
          inventory ??= await providerService.mediaSnapshot();
          const list = await targets.list(signal, inventory);
          const items = await local.describeConnectedMedia(list.modelTargets.items, signal);
          read.assertCurrent();
          const accounts = new Map([...inventory.fixed,...inventory.compatible].map(row=>[row.id,row.account]));
          return items.map(item=>({...item,account:accounts.get(decodeTargetIdentity(item.identity)?.p)}));
        },
        connectedImage: (identity, context, options, account) => routeMedia(identity,
          () => local.completeImage(identity, context, options, streamImage),
          (profile, model) => providerService.completeImage(profile, model, context, options, account)),
        connectedAudio: (identity, form, signal, read, readLocal, account) => routeMedia(identity,
          () => local.transcribe(identity, form, signal, readLocal),
          (profile, model) => providerService.transcribe(profile, model, form, signal, read, account)),
        streamImage, imageProvider, projects: projectsRag,
        resolveContext: (ref, options) => requireOwner("conversationProduct").resolveSpecialistContext(ref, options),
        requestAcceleration: (value, signal) => requireOwner("mirage").requestEnabled(value, signal),
        readPrimary, readAcceleration: () => requireOwner("mirage").snapshot(), fetchFn: fetch,
        llamaArtifact, ffmpegArtifact,
        readImageCatalogueIdentity: async () => Object.freeze({ piGeneration: pi.generation, imageCatalogueArtifactId: artifacts.pi.artifactId }) });
      // R01-B — one auxiliary qualification owner: bind MIRABILE's exact frozen
      // qualification facade through the local auxiliary binding exactly once,
      // before any consumer can parse/admit an auxiliary qualification. The
      // local owner stays fail-closed on duplicate or missing binding.
      local.bindAuxiliaryQualification(mirabile.qualification);
      conversationProduct = createConversationProduct({ owners: managedOwners({hostShield, projectsRag, miracle, mirabile,codeSeam,delegation,mcpConnections:toolConnections}), targets, dataRoot, repoRoot, incarnation: incarnationId, assertIncarnation, retirementSignal,
        createProductSession: (options) => { if (typeof pi.createProductSession !== "function") fail("MIRA_COMPOSITION_NOT_BOUND"); return pi.createProductSession({ ...options, samplingFor: providerService.sampling.samplingFor }); },
        continuity, providerProfiles: providerService, localRuntime: local, hostShield, projectsRag, miracle, mirabile, mirage,
        readPrivateTools: (options) => requireRouter().json("/tools", options),
        // One-arg tool-effect form expects the decoded response; raw Response is the documents-owner shape.
        privateTools: createWebToolRequest((body, options) => requireRouter().toolRequest(body, options), { bundled: true }) });
      local.bindExecutionIntent((targetKey) => mirage.captureDesiredForExecution(targetKey));
      await miracle.initialize();
      await hostShield.initialize();
      await projectsRag.initialize(signal);
      await chatImport.initialize();
      await mirage.initialize();
      await mirabile.initialize();
      await conversationProduct.initialize();
      initialized = true;
    })();
    try { await initializedPromise; } catch (error) { initializedPromise = null; throw error; }
  };
  const activate = () => {
    if (retired || activated) fail("MIRA_COMPOSITION_ORDER_INVALID");
    if (!initialized) fail("MIRA_COMPOSITION_ORDER_INVALID");
    activated = true;
    return Promise.resolve().then(() => projectsRag.activate()).then(() => chatImport.activate()).then(() => mirage.activate()).then(() => mirabile.activate()).then(() => conversationProduct.activate()).then(() => {
      void providerService.refreshAtStartup();
    });
  };
  const beginRetire = () => {
    if (retired) return readerDrain;
    retired = true;
    conversationProduct?.beginRetire();
    mirabile?.beginRetire();
    hostShield.beginRetire();
    codeSeam.beginRetire();
    delegation.retire();
    piPackages.beginRetire();
    mcpConnections.beginRetire();
    chatImport.beginRetire();
    readerDrain = projectsRag.beginRetire();
    providerService?.retireRuntime();
    miracle.retire();
    mirage?.beginRetire();
    local?.beginRetire();
    modelArtifacts?.beginRetire();
    return readerDrain;
  };
  const quiesce = async () => {
    if (!retired) fail("MIRA_COMPOSITION_ORDER_INVALID");
    const first = await Promise.allSettled([Promise.resolve().then(() => conversationProduct?.quiesce()), Promise.resolve().then(() => hostShield.quiesce()), Promise.resolve().then(() => mirabile?.quiesce()), Promise.resolve().then(() => chatImport.quiesce()), codeSeam.quiesce(),delegation.quiesce(),mcpConnections.quiesce(),piPackages.quiesce()]);
    const second = await Promise.allSettled([Promise.resolve().then(() => local?.quiesce()), Promise.resolve().then(() => projectsRag.quiesce()), Promise.resolve().then(() => miracle.quiesce()), Promise.resolve().then(() => mirage?.quiesce()), Promise.resolve().then(() => providerService?.quiesce()), Promise.resolve().then(() => modelArtifacts?.quiesce())]);
    // Classify before the aggregate verdict: a failed sibling owner must not
    // hide the projects owner's own truthful settlement.
    quiescence = Object.freeze({ projectsRag: second[1].status === "fulfilled" });
    const failed = [...first, ...second].filter((result) => result.status === "rejected");
    if (failed.length) throw new AggregateError(failed.map((result) => result.reason), "MIRA_COMPOSITION_CLEANUP_REQUIRED");
    return quiescence;
  };
  const status = () => Object.freeze({ incarnationId, prepared, bound, initialized, activated, retiring: retired, quiescence,
    owners: Object.freeze({ providerProfiles: Boolean(providerService), localRuntime: Boolean(local), conversationProduct: Boolean(conversationProduct), miracle: true, projectsRag: true, hostShield: true, mirabile: Boolean(mirabile), mirage: Boolean(mirage), chatImport: true }) });
  const services = Object.freeze({
    generateReport: (body,signal) => generateReport(body,signal,(id,context,options) => completeText(id,context,options,body.connectionRevision ?? null)),
    get providerProfiles() { return requireOwner("providerProfiles"); },
    get localRuntime() { return requireOwner("localRuntime"); },
    get conversationProduct() { return requireOwner("conversationProduct"); },
    get miracle() { return miracle; },
    get projectsRag() { return projectsRag; },
    get workspaceUi() { return workspaceUi; },
    get toolConnections() { return toolConnections; },
    get piPackages() { return piPackages; },
    get mcpConnections() { return mcpConnections; },
    get codeSeam() { return codeSeam; },
    get chatImport() { return chatImport; },
    get hostShield() { return hostShield; },
    get mirabile() { return requireOwner("mirabile"); },
    get mirage() { return requireOwner("mirage"); },
  });
  // X02.6 — the single stream-continuity instance reaches the conversation decoder.
  const openSearchBrowser = async (signal, verificationId, action = "show") => {
    if (retired) fail("MIRA_COMPOSITION_ORDER_INVALID");
    return requireRouter().toolRequest({ tool: "web_browser_control", params: { action, verificationId } }, { signal });
  };
  const closeSearchBrowser = async () => {
    const signal = AbortSignal.timeout(25000);
    const response = await requireRouter().toolRequest({ tool: "web_browser_control", params: { action: "close" } }, { signal });
    if (!response.ok) throw Error("MIRA_SEARCH_BROWSER_CLOSE_FAILED");
    const result = await response.json();
    if (result.error || JSON.parse(result.plain_text_response)?.closed !== true) throw Error("MIRA_SEARCH_BROWSER_CLOSE_FAILED");
  };
  return Object.freeze({ closeSearchBrowser, openSearchBrowser, services, actions: uiActions.run, assertIncarnation, continuity, prepare, providerFactory, bindRuntime, initializeOwners, activate, beginRetire, quiesce, status });
}
