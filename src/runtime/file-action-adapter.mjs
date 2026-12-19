// src/runtime/file-action-adapter.mjs — native file-action binding rules and the
// root-private action -> acquired artifact lease association. Ephemeral wiring
// over supplied capabilities; not a registry, and it owns no artifact state.
import { isAbsolute, join } from "node:path";
import { createNativeExportWriter } from "../shims/native-export-write.mjs";

const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const isString = (value) => typeof value === "string" && value.length > 0;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const plainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const FILE_KINDS = Object.freeze({ "conversation-export": "export", "archive-export": "archive-export", "source-open": "source-open", "source-email": "source-email", "attachment-extraction": "attachment-extraction", "vendor-login": "vendor-login", "system-search": "system-search", "backup-export": "backup-export", "chat-import-guide": "chat-import-guide" });

// getProjectsRag / getChatImport / getImportGuide are late-bound readers; each returns the owner or a falsy value until bound.
export function createFileActionAdapter({ dataRoot, controlRoots, searchAction, getProjectsRag, getChatImport, getImportGuide } = {}) {
  const assertFileAction = (action, binding = {}) => {
    if (action?.kind === "source-location") {
      const ref = getProjectsRag()?.exports.locationRef(action);
      if (Object.keys(binding).length || !/^[a-f0-9]{64}$/.test(ref)) fail("MIRA_FILE_ACTION_INVALID");
      return Object.freeze({path:join(dataRoot, "projects-rag", "blobs", ref)});
    }
    const ownerKind = FILE_KINDS[action?.kind];
    if (!ownerKind || !action.signal || typeof action.assertCurrent !== "function" || typeof action.markCleanupDebt !== "function" || !plainObject(binding)) fail("MIRA_FILE_ACTION_INVALID");
    const fields = Object.keys(binding).sort().join(",");
    if (ownerKind === "system-search" && (action !== searchAction || fields !== "url" || !/^http:\/\/127\.0\.0\.1:[0-9]+\/mira-system-search#[a-f0-9]{64}$/.test(binding.url))) fail("MIRA_FILE_ACTION_INVALID");
    if (ownerKind === "vendor-login" && (fields !== "url" || !isString(binding.url))) fail("MIRA_FILE_ACTION_INVALID");
    // The import's guide links: its fixed addresses and recognised manifests' links only (D18, D19).
    if (ownerKind === "chat-import-guide" && (fields !== "url" || !isString(binding.url) || !getImportGuide()?.allowed(binding.url))) fail("MIRA_FILE_ACTION_INVALID");
    if ((ownerKind === "source-open" || ownerKind === "source-email" || ownerKind === "export" || ownerKind === "archive-export" || ownerKind === "backup-export") && !UUID.test(binding.artifactId ?? "")) fail("MIRA_FILE_ACTION_INVALID");
    if ((ownerKind === "export" || ownerKind === "archive-export" || ownerKind === "backup-export") && (fields !== "artifactId" && fields !== "artifactId,destination" || fields === "artifactId,destination" && (!isString(binding.destination) || !isAbsolute(binding.destination)))) fail("MIRA_FILE_ACTION_INVALID");
    if (ownerKind === "attachment-extraction" && fields !== "") fail("MIRA_FILE_ACTION_INVALID");
    return Object.freeze({ kind: ownerKind, artifactId: binding.artifactId, destination: binding.destination, signal: action.signal, assertCurrent: action.assertCurrent, markCleanupDebt: action.markCleanupDebt });
  };
  // A backup's staged file is opened through the importer (O3); every other kind is a projects-rag artifact.
  const openArtifact = (artifactId, action) => {
    if (action?.kind === "backup-export") { const chatImport = getChatImport(); if (!chatImport) fail("MIRA_COMPOSITION_NOT_BOUND"); return chatImport.openBackup(artifactId); }
    const projectsRag = getProjectsRag();
    if (!projectsRag) fail("MIRA_COMPOSITION_NOT_BOUND"); return projectsRag.artifacts.acquire(artifactId, "save");
  };
  const writer = createNativeExportWriter({ controlRoots, openArtifact, assertFileAction });
  const bindSelectedDestination = (action, binding) => { assertFileAction(action, binding); return action; };
  // R05-D — the one private root binding: exact action object -> the exact
  // acquired artifact lease for this handoff. Ephemeral wiring, not a registry.
  const desktopHandoffs = new WeakMap();
  const resolveDesktopArtifact = async (action, { artifactId } = {}) => {
    assertFileAction(action, { artifactId });
    const projectsRag = getProjectsRag();
    if (!projectsRag) fail("MIRA_COMPOSITION_NOT_BOUND");
    if (desktopHandoffs.has(action)) fail("MIRA_COMPOSITION_ORDER_INVALID");
    // First authenticate the action/artifact pair through the exports binding
    // (binds once, rejects a second/different ID), then acquire the lease.
    await projectsRag.exports.bindArtifactHandoff(action, { artifactId });
    const leaseHandle = await projectsRag.artifacts.acquire(artifactId, action.kind === "source-email" ? "mail" : "view");
    const held = { artifactId, leaseHandle, settled: false, releaseFailure: null };
    desktopHandoffs.set(action, held);
    // This runtime's FileHandle exposes no path property: derive the canonical owned path from the owner root (fixed contentRef layout). The entry leaves the root binding only after the lease owner reports settlement.
    return Object.freeze({ assertCurrent: action.assertCurrent, bytes: leaseHandle.bytes, path: join(dataRoot, "projects-rag", "artifacts", "objects", artifactId, "content"),
      release: async () => {
        try {
          await leaseHandle.release();
        } catch (error) {
          // F04: the exact action/artifact/lease association and its debt
          // are retained through the owner's quiesce report on a rejected
          // release; no extra lease, reacquire or repeated extension.
          if (desktopHandoffs.get(action) === held) held.releaseFailure = error;
          throw error;
        }
        if (desktopHandoffs.get(action) === held) { held.settled = true; desktopHandoffs.delete(action); }
      }, sha256: leaseHandle.sha256 });
  };
  const extendArtifactHandoff = (action, binding) => {
    // R05-D: same exact retained action, same bound artifact ID, same still
    // unsettled acquired lease; no reacquire, path or second artifact lookup.
    const projectsRag = getProjectsRag();
    if (!projectsRag) fail("MIRA_COMPOSITION_NOT_BOUND");
    const held = desktopHandoffs.get(action);
    // F04: a release failure retains the association with its debt; a
    // repeated extension over the failed lease is an order violation.
    if (!held || held.artifactId !== binding?.artifactId || held.settled || held.releaseFailure) fail("MIRA_COMPOSITION_ORDER_INVALID");
    return projectsRag.exports.extendArtifactHandoff(action, binding);
  };
  return Object.freeze({ assertFileAction, writer, bindSelectedDestination, resolveDesktopArtifact, extendArtifactHandoff });
}
