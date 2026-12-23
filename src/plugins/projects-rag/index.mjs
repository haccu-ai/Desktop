import zlib from "node:zlib";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { atomicReplaceFile } from "../../lib/atomic-file.mjs";
import { createCatalog } from "./catalog.mjs";
import { createImportWriter } from "./import-writer.mjs";
import { createSourceStore } from "./source-store.mjs";
import { createOperationScopes } from "./operation-scope.mjs";
import { createArtifacts } from "./artifacts.mjs";
import { createDocumentService } from "./document-service.mjs";
import { createIndexService } from "./index-service.mjs";
import { createTiffView } from "./reader-tiff.mjs";
import { createWordView } from "./reader-view.mjs";
import { createExports } from "./exports.mjs";
import { createDocumentDependencies } from "./documents/dependencies.mjs";
import { createArchiveFormat } from "./archive-format.mjs";
import { createEmbeddingClient } from "./embedding-client.mjs";
import { scoreVisibleChunks, toolDefinition } from "./retrieval.mjs";
import { createProjectsBackup } from "./backup.mjs";
import { readStanding } from "./standing-context.mjs";
import { buildMcpConfiguration } from "./mcp-launch.mjs";
import { prepareReplayEpoch, removeCurrentReplayEpoch } from "./replay-cleanup.mjs";

const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const fn = (value) => typeof value === "function";
// F-01 — the complete passive Foundation 6 contract declaration.
export const descriptor = Object.freeze({
  product_contract_refs: ["Product/UI Contract §4 projects/sources/personas/Documents", "PA-KNOWLEDGE", "PA-EMBED"],
  provides_capabilities: ["project-access-and-visibility", "source-index-and-retrieval", "document-permit-and-replay", "artifact-and-export-ownership", "projects-artifact-lease", "embedding-use", "project-import-write", "archive-resolution", "attachment-extraction", "backup-part"],
  requires_capabilities: ["model-artifact-acquisition", "local-embedding-capacity", "host-permit", "signed-document-operation", "specialist-artifact-validation", "project-run-and-invalidation", "scoped-native-child"],
  required_pi_api: ["Pi visible tool calls and scoped context contribution"],
  required_vendor_refs: ["Pi 1.11.0@968e93846beaa5c881d32ed95dd8b7be072e323f", "llama.cpp b13583@3432cc9afa7624e8ce6bf6d6da65f7cf05a40f41"],
  allowed_mira_shims: ["S-APP/1", "S-UI-HOST/1"],
  owned_side_effect_families: ["project/source-state-write", "index-and-retrieval", "document-replay-claims", "artifact-and-export-publication", "search-setup-decision-write"],
  durable_state_owner: "projects-rag owns project/source/privacy/lease and replay intent, Pi owns transcript and agent loop",
  durable_namespaces: ["projects-rag/", "web-browser/search-setup-complete", "web-browser/<root-sha256>/search-setup-complete"],
  instance_scope: "HYBRID",
  cardinality_key: "MIRA_USER_DATA_ROOT_INCARNATION",
  session_binding_mode: "incarnation data owner plus admitted operation and context bindings",
  pi_providers_registered: [],
  pi_tools_registered: ["search_project_sources"],
  pi_hooks_registered: [],
  browser_surface_contributions: ["existing project/source/artifact HTTP projections"],
  startup: "initialize scoped catalog, sources, index, documents and retrieval dependencies before activation",
  failure_degraded_behavior: "unavailable/index/document errors preserve source privacy, lease and native cleanup debt",
  shutdown_cleanup: "fence then join retrieval/exports/index/documents, scopes/sources and artifacts",
  migration_version_law: "unchanged accepted projects-rag catalog, source, replay epoch and artifact schemas",
  security_trust_class: "controlled-first-party private project visibility with signed operation permit",
  plugin_id: "projects-rag",
  plugin_contract_version: "1.0.0-phase4",
});

// One incarnation projects-rag HYBRID owner: metadata, source/index lifecycle,
// signed Documents operations, exports and the private MCP launch producer.
export function createProjectsRag({ readLocalTargets, dataRoot, repoRoot, incarnation, assertIncarnation, retirementSignal, verifiedDocuments, nodePath, privateTools, readPrivateTools, acquireEmbedding, parseAuxiliaryQualification, modelArtifacts, nativeFiles, resolveRun, resolveSpecialistOperation, assertSpecialistArtifact, invalidateContributions } = {}) {
  if (typeof dataRoot !== "string" || !dataRoot || typeof repoRoot !== "string" || !repoRoot || typeof incarnation !== "string" || !incarnation ||
      !fn(assertIncarnation) || !fn(privateTools) || !fn(readPrivateTools) || !fn(acquireEmbedding) || !fn(parseAuxiliaryQualification) ||
      !fn(resolveRun) || !fn(resolveSpecialistOperation) || !fn(assertSpecialistArtifact) || !fn(invalidateContributions) ||
      !verifiedDocuments || typeof verifiedDocuments.root !== "string" || typeof verifiedDocuments.artifactId !== "string" ||
      (retirementSignal !== null && !(retirementSignal instanceof AbortSignal)) || (typeof nodePath !== "string") ||
      (modelArtifacts !== undefined && (!modelArtifacts || !fn(modelArtifacts.acquire)))) fail("MIRA_PROJECTS_RAG_INVALID");
  const root = join(dataRoot, "projects-rag");
  let retiring = false, initialized = false, initializedPromise = null, activated = false;
  let embeddingQualification = null;
  // The exact current replay epoch: set only after the MCP config carrying it
  // was published, so a fresh epoch is never effect-authoritative before
  // publication.  Stale-namespace removal and current-epoch cleanup are the
  // owner's narrow replay-file capabilities (projects-rag owns replay files;
  // AppProcess owns physical containment/final release).
  let currentReplayEpoch = null;
  // The fixed embedding qualification record: its shipped bytes are read once
  // during metadata initialization through the bound pure parser and kept as
  // an immutable record; readQualification is the synchronous reader the
  // embedding client gates every acquisition on.
  const readQualification = () => embeddingQualification;
  const embeddingClient = createEmbeddingClient({ modelArtifacts: modelArtifacts === undefined ? null : modelArtifacts, acquireEmbedding, readQualification, assertIncarnation, retirementSignal });
  const live = () => { if (retiring) fail("MIRA_PROJECTS_RAG_RETIRED"); retirementSignal?.throwIfAborted(); assertIncarnation(); };
  const deps = createDocumentDependencies(verifiedDocuments);
  const { imageSize } = deps.requirePublic("image-size");
  const catalog = createCatalog({ root, now: () => new Date(), onInvalidate: (change) => {
    try {
      if (change.sourceIds?.length) {
        // Full-identity cancellation: the post-commit snapshot is the
        // current truth.  A source whose row is already gone carries no
        // current identity — the index's own currentness checks handle it —
        // so an ID-only cancel is never issued.
        const snapshot = catalog.snapshot();
        const entries = [];
        for (const id of change.sourceIds) {
          const row = snapshot.sources.find((candidate) => candidate.id === id);
          if (row) entries.push({ id: row.id, revision: row.revision, contentHash: row.contentHash });
        }
        if (entries.length) indexService.cancel(entries);
      }
    } catch { /* admission closed; publication debt is owned by index */ }
    try { invalidateContributions(change); } catch (error) { error.code ??= "MIRA_PROJECTS_RAG_INVALIDATION_DEBT"; throw error; }
  } });
  const sources = createSourceStore({ root: join(root, "blobs"), catalog, assertIncarnation, retirementSignal, onCommitted: (record) => indexService.enqueue(record) });
  const resolveSourceWork = (ref) => indexService.resolveWork(ref);
  const resolveUiAction = (ref, options) => exportsOwner.resolveAction(ref, options);
  const scopes = createOperationScopes({ root: join(root, "operations"), incarnation, assertIncarnation, retirementSignal, catalog, sources,
    resolveRun, resolveSourceWork, resolveUiAction });
  const resolveOperation = (owner, operationId, { cleanup = false } = {}) => {
    // cleanup:true propagates unchanged into the scopes/export-action
    // resolution so a failed owned stage can be cleaned after the ordinary
    // live/source/cancel guards have failed.
    if (owner === "projects-rag") return scopes.resolveArtifactOperation(operationId, { cleanup });
    if (owner === "mirabile") return resolveSpecialistOperation(operationId, { cleanup });
    fail("MIRA_ARTIFACT_OPERATION_INVALID");
  };
  const artifacts = createArtifacts({ root: join(root, "artifacts"), now: Date.now, resolveOperation });
  const documents = createDocumentService({ scopes, artifacts, privateTools, readPrivateTools, assertIncarnation, retirementSignal });
  const indexService = createIndexService({ root: join(root, "indexes"), catalog, sources, extract: documents.extract, acquireEmbedding: (options) => embeddingClient.acquire(options), assertIncarnation, retirementSignal });
  // The retrieval owner tracks its admitted reads as real work: beginRetire
  // aborts every admitted read through its owned controller, and quiesce
  // joins the real work — no quiescent result while an owned read remains
  // pending.  Failed retrieval work is retained as cleanup debt and
  // reported, never swallowed.
  const retrievalWorks = new Set(), retrievalControllers = new Set(), retrievalDebts = new Set();
  let retrievalRetiring = false;
  const retrieval = Object.freeze({
    toolDefinition,
    async search(ref, { query, limit } = {}, signal) {
      live(); if (retrievalRetiring) fail("MIRA_PROJECTS_RAG_RETIRED");
      if (typeof query !== "string" || !query.trim()) fail("MIRA_PROJECT_SEARCH_INVALID");
      const parent = resolveRun(ref);
      parent.assertCurrent();
      const visibility = parent.searchVisibility ?? parent.visibility;
      if (!visibility || typeof visibility.assertCurrent !== "function" || !Array.isArray(visibility.sources)) fail("MIRA_PROJECT_RUN_INVALID");
      visibility.assertCurrent();
      const snapshot = catalog.snapshot();
      const identities = visibility.sources.map((source) => {
        const row = snapshot.sources.find((candidate) => candidate.id === source.id && candidate.revision === source.revision);
        if (!row) fail("MIRA_PROJECT_RUN_INVALID");
        return { id: source.id, revision: source.revision, contentHash: row.contentHash };
      });
      const ready = indexService.captureReady(identities);
      // One owned controller composes the caller signal with retrieval
      // retirement so an admitted read can be aborted at beginRetire.
      const controller = new AbortController();
      const onCallerAbort = () => controller.abort(signal.reason);
      if (signal?.aborted) controller.abort(signal.reason);
      else signal?.addEventListener("abort", onCallerAbort, { once: true });
      const work = (async () => {
        const use = await embeddingClient.acquire({ signal: controller.signal });
        // A settled semantic result (success or ordinary failure) is not
        // cleanup debt; only a failed physical release of this work's own
        // embedding use is actual unresolved cleanup debt.
        let embedError = null, queryEmbedding, releaseDebt = null;
        try { [queryEmbedding] = await use.embed([query.trim()], { signal: controller.signal }); }
        catch (error) { embedError = error; }
        try { await use.release(); }
        catch (error) { releaseDebt = error; retrievalDebts.add(releaseDebt); }
        if (embedError) throw embedError;
        visibility.assertCurrent();
        ready.assertCurrent();
        const paths = new Map(visibility.sources.map((source) => [source.id, source]));
        const chunks = ready.records.flatMap((record) => record.chunks.map((chunk) => {
          const owner = paths.get(record.source.id);
          return { source: owner?.path ?? record.source.id, location: chunk.location, text: chunk.text, terms: chunk.terms, embedding: chunk.embedding, origin: owner?.origin ?? null };
        }));
        const result = Object.freeze({ results: scoreVisibleChunks({ query: query.trim(), queryEmbedding, chunks, limit }),
          project: visibility.project, conversationId: visibility.conversationId, sourceRevision: visibility.sourceRevision });
        if (releaseDebt) throw releaseDebt;
        return result;
      })();
      retrievalWorks.add(work); retrievalControllers.add(controller);
      work.then(
        () => { signal?.removeEventListener("abort", onCallerAbort); retrievalWorks.delete(work); retrievalControllers.delete(controller); },
        (error) => { signal?.removeEventListener("abort", onCallerAbort); retrievalWorks.delete(work); retrievalControllers.delete(controller); }
      );
      return work;
    },
    captureContribution(ref, signal) {
      live();
      const parent = resolveRun(ref);
      parent.assertCurrent();
      parent.visibility.assertCurrent();
      return Object.freeze({ project: parent.visibility.project, sources: parent.visibility.sources, sourceRevision: parent.visibility.sourceRevision,
        assertCurrent: () => parent.visibility.assertCurrent() });
    },
    beginRetire() {
      retrievalRetiring = true;
      // Abort every admitted read through its owned controller.
      for (const controller of [...retrievalControllers]) controller.abort(new DOMException("MIRA_PROJECTS_RAG_RETIRED", "AbortError"));
    },
    async quiesce() {
      // Join the real admitted work; report retained debt, do not swallow.
      await Promise.allSettled([...retrievalWorks]);
      if (retrievalDebts.size) throw retrievalDebts.values().next().value;
    },
  });
  const exportsOwner = createExports({ catalog, sources, scopes, artifacts,
    documents: Object.freeze({ ...documents, formats: Object.freeze({ tiffView:createTiffView(deps), wordView:createWordView(deps.requirePublic("jszip")), archiveFormat: createArchiveFormat({ JSZip: deps.requirePublic("jszip"), tar: deps.requirePublic("tar-stream"), zlib }) }) }),
    nativeFiles, assertIncarnation, retirementSignal });
  const importWriter = createImportWriter({ catalog, sources });
  const publicIndex = Object.freeze({ initialize: indexService.initialize, activate: indexService.activate, enqueue: indexService.enqueue,
    cancel: indexService.cancel, captureReady: indexService.captureReady, indexStatuses: indexService.indexStatuses, beginRetire: indexService.beginRetire, quiesce: indexService.quiesce });
  return Object.freeze({
    prepareMcpConfiguration: async ({ nodePath: canonicalNode, repoRoot: applicationRoot, parentEnvironmentKeys } = {}) => {
      live();
      if (typeof canonicalNode !== "string" || !canonicalNode.startsWith("/") || typeof applicationRoot !== "string" || !applicationRoot.startsWith("/") ||
          !Array.isArray(parentEnvironmentKeys) || !parentEnvironmentKeys.every((key) => typeof key === "string")) fail("MIRA_MCP_PREPARATION_INVALID");
      // Stale prior-epoch replay namespaces are removed before the fresh
      // epoch's config is published; a failure blocks readiness here and the
      // ordinary startup-failure cleanup may then release the incarnation
      // cleanly so the same data root can reacquire and retry.
      const { launch, replay } = await prepareReplayEpoch(dataRoot, scopes.prepare);
      const config = buildMcpConfiguration({ root, dataRoot, canonicalNode, applicationRoot, parentEnvironmentKeys, launch, verifiedDocuments });
      const bytes = Buffer.from(`${JSON.stringify(config)}\n`);
      const path = join(root, "mcp-servers.json");
      await atomicReplaceFile(path, bytes);
      const info = await stat(path);
      if (!info.isFile() || (info.mode & 0o777) !== 0o600) fail("MIRA_MCP_PREPARATION_INVALID");
      // Only a published config makes the fresh epoch authoritative.
      currentReplayEpoch = replay;
      return Object.freeze({ path, bytes });
    },
    async initialize(signal) {
      if (initializedPromise) return initializedPromise;
      initializedPromise = (async () => {
        live();
        if (initialized) return;
        try { embeddingQualification = parseAuxiliaryQualification(await readFile(new URL("./qualifications/embedding-cpu.json", import.meta.url))) ?? null; }
        catch { embeddingQualification = null; }
        await catalog.initialize();
        await sources.initialize();
        await artifacts.initialize();
        await documents.initialize(signal);
        await indexService.initialize();
        initialized = true;
      })();
      try { return await initializedPromise; } catch (error) { initializedPromise = null; throw error; }
    },
    activate() {
      live();
      if (!initialized) fail("MIRA_PROJECTS_RAG_UNINITIALIZED");
      if (activated) fail("MIRA_PROJECTS_RAG_ACTIVATION_INVALID");
      activated = true;
      artifacts.activate();
      indexService.activate();
    },
    catalog, sources, index: publicIndex, retrieval, documents, exports: exportsOwner, artifacts, importWriter,
    archiveDependencies(name) {
      if (name !== "tar-stream" && name !== "unzipper") throw new Error("DOCUMENT_DEPENDENCY_UNVERIFIED");
      return deps.resolvePublic(name);
    },
    // The backup part (O3): the catalog cut to the chosen items and their sources' files.
    backup: createProjectsBackup({ root, catalog, writer: importWriter, indexService, readLocalTargets }),
    // R03-H (E19-RCV-006): one typed project/persona/source access capture
    // per uncommitted conversation aggregate. One catalog-revision capture
    // plus one visibility capture, taken synchronously with no await
    // between them; their joined assertCurrent is the assignment/revision
    // fence for the whole aggregate. The DTO is the prompt's typed access
    // facts — the closed Host access fact, never a capability.
    async resolveAccess({ conversationId, projectId, personaIds, access, signal } = {}) {
      live();
      if (typeof conversationId !== "string" || !conversationId ||
          (projectId !== "general" && (typeof projectId !== "string" || !projectId)) ||
          !Array.isArray(personaIds) || personaIds.some((id) => typeof id !== "string" || !id) ||
          new Set(personaIds).size !== personaIds.length ||
          !access || typeof access !== "object" || Array.isArray(access) ||
          Object.keys(access).sort().join(",") !== "conversationId,epoch,mode" ||
          access.conversationId !== conversationId ||
          !["chat", "ask", "full"].includes(access.mode) ||
          !Number.isSafeInteger(access.epoch) || access.epoch < 0 ||
          !signal || typeof signal.throwIfAborted !== "function") fail("MIRA_PROJECT_ACCESS_INVALID");
      for (let attempt = 1; ; attempt += 1) {
      signal.throwIfAborted();
      const catalogCapture = catalog.capture();
      if (process.env.MIRA_DEBUG_CATWRITES) console.log("RESOLVE-ACCESS projectId=" + projectId + " conversationId=" + conversationId + " chats=" + JSON.stringify(catalogCapture.snapshot.chats) + " rev=" + catalogCapture.revision);
      const visibility = catalog.captureVisibility({ projectId, conversationId });
      const personaViews = catalog.capturePersonaViews({ projectId, conversationId, personaIds, base: visibility });
      const snapshot = catalogCapture.snapshot;
      if (projectId !== "general" && !(Array.isArray(snapshot.chats[conversationId]) && snapshot.chats[conversationId].includes(projectId))) fail("MIRA_PROJECT_ACCESS_INVALID");
      const assigned = snapshot.personaChats[conversationId]?.selections?.[projectId]?.personaIds ?? [];
      const personas = personaIds.map((id) => {
        if (!assigned.includes(id)) fail("MIRA_PROJECT_PERSONA_NOT_ASSIGNED");
        const row = snapshot.personas.find((candidate) => candidate.id === id);
        if (!row) fail("MIRA_PROJECT_PERSONA_NOT_ASSIGNED");
        return Object.freeze({ id: row.id, title: row.title, instructions: row.instructions, revision: row.revision, ...(row.discussionPrompt ? {discussionPrompt:row.discussionPrompt} : {}), ...(row.modelBinding ? { modelBinding: row.modelBinding } : {}) });
      });
      const contributions = await readStanding({ standing: visibility.standing, acquire: (identity, held) => sources.acquire(identity, held), signal });
      signal.throwIfAborted();
      try { catalogCapture.assertCurrent(); visibility.assertCurrent(); personaViews.assertCurrent(); }
      catch (error) { if (error?.code === "MIRA_PROJECT_SCOPE_STALE" && attempt < 3) continue; throw error; }
      return Object.freeze({
        project: visibility.project,
        personas: Object.freeze(personas),
        sources: visibility.sources,
        // DP15 closed artifact invariant: a source revision is null or a
        // positive integer. The visibility store revision 0 (no committed
        // source) is the empty fact, not revision zero — normalize it so the
        // capture's DTO satisfies the same closed shape downstream records do.
        sourceRevision: visibility.sourceRevision > 0 ? visibility.sourceRevision : null,
        access: Object.freeze({ mode: access.mode, epoch: access.epoch }),
        visibility,
        visibilityFor: (id) => personaViews.visibilityFor(id),
        contributions,
        assertCurrent() { catalogCapture.assertCurrent(); visibility.assertCurrent(); personaViews.assertCurrent(); },
      });
      }
    },
    inspectRaster(bytes) {
      live();
      const value = imageSize(Buffer.from(bytes));
      // The shared typed boundary: positive safe-integer dimensions AND a
      // safe-integer pixel product, so untrusted headers cannot cross it
      // with arithmetic facts outside the selected safe domain.
      if (!value || typeof value.type !== "string" || !value.type || !Number.isSafeInteger(value.width) || !Number.isSafeInteger(value.height) || value.width <= 0 || value.height <= 0 || !Number.isSafeInteger(value.width * value.height))
        fail("MIRA_RASTER_INVALID");
      return Object.freeze({ type: value.type, width: value.width, height: value.height });
    },
    async acquireSpecialistInput(artifactId, operationId) {
      live();
      assertSpecialistArtifact(operationId, artifactId);
      // The admitted specialist job holds a live reference to the artifact;
      // the closed DP15 reference action authorizes this read.
      const lease = await artifacts.acquire(artifactId, "reference");
      try {
        // Reassert the actual operation after the open; on failed
        // reassertion the lease is closed/released before propagating.
        assertSpecialistArtifact(operationId, artifactId);
      } catch (error) {
        await lease.release().catch(() => {});
        throw error;
      }
      return lease;
    },
    stage(spec) { live(); return artifacts.stage(spec); },
    publishMany(items) { live(); return artifacts.publishMany(items); },
    // Authenticated failMany cleanup stays admissible after the root
    // retirement begins: only the retirement signal and incarnation guards
    // apply, never the ordinary retiring admission fence.
    failMany(ids, owner) {
      retirementSignal?.throwIfAborted(); assertIncarnation();
      return artifacts.failMany(ids, owner);
    },
    // U4-S3: one narrow current-epoch cleanup, callable after
    // projects/Documents quiescence with an affirmative native-clean token.
    // It deletes only the exact current epoch and reports the truthful
    // outcome; it never releases the AppProcess (the composition owns that
    // decision) and never inspects PID/marker containment state.
    async cleanupCurrentReplayEpoch({ nativeClean } = {}) {
      // Authority is the retained incarnation (exact lease + acquisition),
      // not the retirement signal: this capability runs inside the
      // retirement flow, where the child exit has already aborted the app
      // signal.  The affirmative nativeClean token is the caller's proof.
      assertIncarnation();
      if (nativeClean !== true) fail("MIRA_REPLAY_EPOCH_CLEANUP_INVALID");
      if (!currentReplayEpoch) return Object.freeze({ removed: false });
      if (!await removeCurrentReplayEpoch(dataRoot, currentReplayEpoch)) return Object.freeze({ removed: false });
      currentReplayEpoch = null;
      return Object.freeze({ removed: true });
    },
    beginRetire() {
      retiring = true;
      retrieval.beginRetire();
      exportsOwner.beginRetire();
      const reader = indexService.beginRetire();
      documents.beginRetire();
      scopes.beginRetire();
      sources.beginRetire();
      artifacts.beginRetire();
      catalog.beginRetire();
      return reader;
    },
    async quiesce() {
      const writers = await Promise.allSettled([retrieval.quiesce(), exportsOwner.quiesce(), indexService.quiesce(), documents.quiesce()]);
      const settlement = await Promise.allSettled([scopes.quiesce(), sources.quiesce(), artifacts.dispose()]);
      await catalog.quiesce();
      const failure = [...writers, ...settlement].find((result) => result.status === "rejected");
      if (failure) throw failure.reason;
    },
  });
}
