import { handoffArchive } from "./archive-handoff.mjs";
import { readSourceView } from "./reader-view.mjs";
import { reportTargets, archiveTargetIds, projectArchiveSaveTargets, validShareDestinations } from "../../lib/share-destinations.mjs";
import { assertArchiveThreads as threadSet, ownerRow, pickedSources, recheckSelection } from "./archive-membership.mjs";
import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { documentParagraphs, exportPreamble, markdownChatExport, markdownMemory, safeExportStem, textChatExport } from "./export-formats.mjs";
import { archiveSafePart as safeArchivePart } from "./archive-format.mjs";

const reportSubject = "Shared file from HACCU Desktop";
const TOKEN = /^mira-source:([0-9a-f-]{36}):([1-9][0-9]*)$/;
import { ATTACHMENT_FORMATS } from "../../lib/attachment-formats.mjs";
const LIMIT = 64 * 1024 * 1024;
const ARCHIVE_LIMIT = 528 * 1024 * 1024;
const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const bool = (value) => value === true || value === false;
const stampOf = (date) => date.toISOString().replace(/[:.]/g, "-");
const titleOf = (value, fallback = "Chat export") => { const text = String(value ?? "").trim().slice(0, 160); return text || fallback; };
const messageFacts = (messages) => {
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 1000) fail("MIRA_EXPORT_MESSAGES_INVALID");
  let total = 0;
  for (const row of messages) {
    if (!plain(row) || !["user", "assistant"].includes(row.role) || typeof row.content !== "string") fail("MIRA_EXPORT_MESSAGES_INVALID");
    const content = row.content.trim();
    if (!content.length || content.length > 200000) fail("MIRA_EXPORT_MESSAGES_INVALID");
    total += content.length;
  }
  if (total > 10000000) fail("MIRA_EXPORT_MESSAGES_TOO_LARGE");
};
const threadFacts = (threads, expectedProjectId) => {
  if (!Array.isArray(threads) || threads.length > 500) fail("MIRA_EXPORT_THREADS_INVALID");
  const seen = new Set(); let total = 0;
  for (const thread of threads) {
    if (!plain(thread) || typeof thread.id !== "string" || !thread.id || typeof thread.projectId !== "string" || !thread.projectId ||
        typeof thread.title !== "string" || !Array.isArray(thread.messages)) fail("MIRA_EXPORT_THREADS_INVALID");
    if (expectedProjectId && thread.projectId !== expectedProjectId) fail("MIRA_EXPORT_THREADS_INVALID");
    const key = `${thread.projectId}\u0000${thread.id}`;
    if (seen.has(key)) fail("MIRA_EXPORT_THREADS_INVALID");
    seen.add(key);
    messageFacts(thread.messages);
    total += thread.messages.reduce((sum, row) => sum + row.content.trim().length, 0);
  }
  if (total > 20000000) fail("MIRA_EXPORT_THREADS_TOO_LARGE");
};

// Canonical export owner: conversation exports, selective archives, and the
// mira-source token handoffs to the native file actions.
export function createExports({ catalog, sources, scopes, artifacts, documents, nativeFiles, assertIncarnation = () => {}, retirementSignal } = {}) {
  if (!catalog || typeof catalog.snapshot !== "function" || !sources || typeof sources.publishUpload !== "function" || typeof sources.acquire !== "function" ||
      !scopes || typeof scopes.begin !== "function" || !artifacts || typeof artifacts.stage !== "function" || typeof artifacts.extendHandoff !== "function" ||
      !documents || typeof documents.execute !== "function" || !documents.formats || typeof documents.formats.archiveFormat?.buildSelectiveArchive !== "function" ||
      !nativeFiles || typeof nativeFiles.saveArtifact !== "function" || typeof nativeFiles.openFile !== "function" || typeof nativeFiles.mailFile !== "function" ||
      typeof assertIncarnation !== "function") fail("MIRA_EXPORTS_INVALID");
  let retiring = false;
  // One file-action serialization slot for archive generation: the heavy
  // source-lease reads and compressed build never overlap another archive.
  let archiveSlot = Promise.resolve();
  const actions = new Map();
  const workLedger = new Map();
  const entries = new Map();
  const pending = new Set();
  const live = () => { if (retiring) fail("MIRA_EXPORTS_RETIRED"); retirementSignal?.throwIfAborted(); assertIncarnation(); };
  const track = (work) => { pending.add(work); work.finally(() => pending.delete(work)).catch(() => {}); return work; };
  // One settlement/removal path: a retained action leaves the ledgers only
  // after its tracked effects settle; a first cleanup debt keeps it retained
  // and settlement — and quiesce — fail truthfully instead of reporting a
  // clean success while the action's own physical cleanup is unproved.
  const settleAction = (entry) => {
    if (entry.settled) return entry.settled;
    entry.settled = (async () => {
      await Promise.allSettled([...entry.effects]);
      // Settlement owns the abort-link retirement: the linked long-lived
      // signals lose their listener as soon as the effects have joined, in
      // both the clean and the debt-retained paths.
      for (const detach of entry.detach) detach();
      if (entry.debt) throw entry.debt;
      entry.removed = true;
      actions.delete(entry.capability.operationId);
      workLedger.delete(entry.capability);
      entries.delete(entry.capability);
    })();
    return entry.settled;
  };
  // A route settles its action exactly once around its body: a retained
  // cleanup debt alone replaces the would-be clean success (unproved cleanup
  // is not a clean success), and a body failure keeps its own code as the
  // primary failure while the debt rides along as a retained error.
  const settleRoute = (capability, body) => (async () => {
    let error = null;
    let result;
    try { result = await body(); } catch (routeError) { error = routeError; }
    try { await capability.settle(); }
    catch (debt) {
      if (!error) throw debt;
      const combined = new AggregateError([error, debt], "The export failed and its physical cleanup is unproved.");
      combined.code = error.code;
      throw combined;
    }
    if (error) throw error;
    return result;
  })();
  function createUiAction({ kind, selection, signal, sourceRevision = null, maxOutputBytes = LIMIT }) {
    live();
    if (!["attachment-extraction", "conversation-export", "archive-export", "source-open", "source-location", "source-email"].includes(kind)) fail("MIRA_EXPORT_ACTION_INVALID");
    const actionId = randomUUID();
    // Each action owns its AbortController.  External request/retirement
    // signals abort it through their abort events; the owner's own retirement
    // aborts the controller directly and never dispatches a synthetic event
    // on the exposed signal.
    const controller = new AbortController();
    const entry = { controller, effects: new Set(), debt: null, removed: false, settled: null, detach: [], boundArtifactId: null };
    const linked = [signal, retirementSignal].filter((value) => value instanceof AbortSignal);
    const onAbort = (event) => { if (!controller.signal.aborted) controller.abort(event?.target?.reason ?? new Error("MIRA_EXPORT_ACTION_ABORTED")); };
    for (const candidate of linked) {
      candidate.addEventListener("abort", onAbort, { once: true });
      entry.detach.push(() => candidate.removeEventListener("abort", onAbort));
    }
    if (linked.some((candidate) => candidate.aborted)) controller.abort(linked.find((candidate) => candidate.aborted)?.reason ?? new Error("MIRA_EXPORT_ACTION_ABORTED"));
    const capability = Object.freeze({ kind, operationId: actionId, signal: controller.signal, sourceRevision,
      references: Object.freeze([]), maxOutputBytes, selection,
      assertCurrent() { if (entry.removed || actions.get(actionId) !== capability || controller.signal.aborted) fail("MIRA_EXPORT_ACTION_STALE"); },
      trackEffect(work) { if (!work || typeof work.then !== "function") fail("MIRA_EXPORT_ACTION_INVALID"); entry.effects.add(work); work.finally(() => entry.effects.delete(work)).catch(() => {}); return work; },
      markCleanupDebt(error) { if (!entry.debt) entry.debt = error ?? Object.assign(new Error("MIRA_EXPORT_CLEANUP_DEBT"), { code: "MIRA_EXPORT_CLEANUP_DEBT" }); },
      assertWritersSettled() { if (entry.effects.size) fail("MIRA_EXPORT_WRITERS_ACTIVE"); },
      // UI export admissions carry no file inputs: the generation fields are
      // constructed from the captured transcript, never from an input lease.
      selectDocumentInputs: async () => Object.freeze([]),
      settle() { return settleAction(entry); } });
    entry.capability = capability;
    actions.set(actionId, capability); workLedger.set(capability, capability); entries.set(capability, entry);
    return capability;
  }
  const readLease = async (lease, signal) => {
    const hash = createHash("sha256");
    const chunks = [];
    let bytes = 0;
    const stream = await lease.openRead();
    for await (const chunk of stream) {
      signal?.throwIfAborted();
      bytes += chunk.byteLength; hash.update(chunk); chunks.push(chunk);
      if (bytes > LIMIT) fail("MIRA_EXPORT_INPUT_TOO_LARGE");
    }
    lease.assertCurrent();
    const data = Buffer.concat(chunks);
    if (bytes !== lease.bytes || data.byteLength !== lease.bytes || hash.digest("hex") !== lease.sha256) fail("MIRA_EXPORT_INPUT_INVALID");
    return data;
  };
  const publishOutput = async (action, fileName, mediaType, bytes, sourceRevision) => {
    const stage = await artifacts.stage({ owner: "projects-rag", mediaType, fileName, retention: "temporary", sourceRevision, operationId: action.operationId });
    // Record the returned stage ID immediately before the first write; a
    // failed write/verification cleans exactly this known stage, only after
    // the actual tracked writers settle, and retains the resolver
    // association until clean.
    const knownStage = stage.id;
    try {
      // The actual write is tracked as the action's effect so settlement and
      // stage cleanup join it.
      await action.trackEffect(writeFile(stage.outputPath, bytes, { flag: "wx", mode: 0o600 }));
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      return (await artifacts.publishMany([{ id: stage.id, expected: { revision: 1, operationId: action.operationId, bytes: bytes.byteLength, sha256, mediaType } }]))[0];
    } catch (error) {
      try { await artifacts.failMany([knownStage], { owner: "projects-rag", operationId: action.operationId }); }
      catch (cleanupError) { action.markCleanupDebt(cleanupError); }
      throw error;
    }
  };
  const sourceRecord = (state, identity) => state.sources.find((row) => row.id === identity.id && row.revision === identity.revision && (identity.contentHash === undefined || row.contentHash === identity.contentHash)) ?? null;
  async function archiveEntries(state, kind, id, selection, exportedAt, action, picked) {
    const entries = [];
    const push = (name, data) => { if (entries.length >= 2000) fail("MIRA_ARCHIVE_ENTRIES_EXCEEDED"); entries.push({ name, data }); };
    const projectOf = (projectId) => state.projects.find((row) => row.id === projectId);
    const sourceRows = (ownerKind, ownerId) => state.sources.filter((row) => row.ownerKind === ownerKind && row.ownerId === ownerId);
    const threadEntry = (thread, prefix) => {
      const metadata = exportPreamble(titleOf(thread.title), projectOf(thread.projectId), exportedAt);
      push(`${prefix}/Threads/${safeArchivePart(thread.title)}`, Buffer.from(markdownChatExport(metadata, thread.messages)));
    };
    const sourceEntry = async (record, prefix) => {
      const lease = await sources.acquire({ id: record.id, revision: record.revision, contentHash: record.contentHash }, action.signal);
      try { push(`${prefix ? prefix + "/" : ""}Sources/${safeArchivePart(record.name)}`, await readLease(lease, action.signal)); } finally { await lease.release().catch((error) => action.markCleanupDebt(error)); }
    };
    if (picked) {
      for (const record of picked) await sourceEntry(record, "");
    } else if (kind === "projects") {
      const project = projectOf(id);
      if (!project) fail("MIRA_EXPORT_NOT_FOUND");
      for (const thread of selection.threads) threadEntry(thread, project.name);
      if (selection.includeSources) for (const record of sourceRows("projects", id)) await sourceEntry(record, project.name);
    } else if (kind === "portfolios") {
      for (const member of selection.projects) {
        const project = projectOf(member.id);
        if (!project) fail("MIRA_EXPORT_MEMBERSHIP_STALE");
        if (member.threads) for (const thread of selection.threads.filter((thread) => thread.projectId === member.id)) threadEntry(thread, `Projects/${project.name}`);
        if (member.sources) for (const record of sourceRows("projects", member.id)) await sourceEntry(record, `Projects/${project.name}`);
      }
      if (selection.includePortfolioSources) for (const record of sourceRows("portfolios", id)) await sourceEntry(record, "Portfolio Sources");
    } else {
      for (const name of selection.sourceNames) {
        const record = sourceRows("libraries", id).find((row) => row.name === name);
        if (record) await sourceEntry(record, "Sources");
      }
    }
    if (!entries.length) fail("MIRA_EXPORT_SELECTION_EMPTY");
    return entries;
  }
  // R05-D — trusted internal binding: exactly one published artifact per
  // retained action, bound after the canonical publishOutput receipt and
  // before the native dispatch; same ID idempotent, second ID rejects.
  const bindArtifactHandoff = (action, { artifactId } = {}) => {
    live();
    if (typeof artifactId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(artifactId)) fail("MIRA_EXPORT_INPUT_INVALID");
    const capability = typeof action === "string" ? actions.get(action) : workLedger.get(action);
    if (!capability) fail("MIRA_EXPORT_ACTION_STALE");
    const entry = entries.get(capability);
    if (entry.boundArtifactId && entry.boundArtifactId !== artifactId) fail("MIRA_EXPORT_INPUT_INVALID");
    entry.boundArtifactId = artifactId;
  };
  return Object.freeze({
    shareTargets: async signal => nativeFiles.shareTargets ? reportTargets(await nativeFiles.shareTargets(signal)) : [],
    bindArtifactHandoff,
    async conversation(selection, signal) {
      const work = track((async () => {
        live();
        if (!plain(selection) || !bool(selection.addToProject) || !bool(selection.saveAs) || !bool(selection.email) ||
            !["pdf", "md", "txt", "docx"].includes(selection.format) || !["note", "decision", "assumption", "instruction"].includes(selection.memoryType) ||
            typeof selection.title !== "string" || !selection.title || !Array.isArray(selection.messages) || typeof selection.projectId !== "string") fail("MIRA_EXPORT_INVALID");
        if (!validShareDestinations(selection)) fail("MIRA_EXPORT_INVALID");
        // Snapshot granted recipients before the first await. Never resolve a
        // subsequent target from caller-owned state or widen a retry.
        if (selection.destinations) selection = Object.freeze({...selection, destinations:Object.freeze([...selection.destinations])});
        messageFacts(selection.messages);
        if (selection.generatedReport !== undefined && (!bool(selection.generatedReport) ||
            (selection.generatedReport && (selection.messages.length !== 2 || selection.messages.some(row => row.role !== "assistant"))))) fail("MIRA_EXPORT_INVALID");
        const state = catalog.snapshot();
        const project = state.projects.find((row) => row.id === selection.projectId);
        if (!project) fail("MIRA_EXPORT_NOT_FOUND");
        if (selection.addToProject) {
          const target = state.projects.find((row) => row.id === selection.sourceProjectId);
          if (!target || target.system) fail("MIRA_EXPORT_TARGET_STALE");
        }
        if (selection.portfolioId) {
          const portfolio = state.portfolios.find((row) => row.id === selection.portfolioId);
          if (!portfolio || !portfolio.projectIds.includes(project.id)) fail("MIRA_EXPORT_PORTFOLIO_STALE");
        }
        const title = titleOf(selection.title);
        const exportedAt = new Date();
        const stamp = stampOf(exportedAt);
        const stem = safeExportStem(title);
        const metadata = { ...exportPreamble(title, project, exportedAt), generatedReport: selection.generatedReport };
        const fileName = `${stem}-${stamp}${selection.format === "txt" ? ".text" : `.${selection.format}`}`;
        const action = createUiAction({ kind: "conversation-export", selection: Object.freeze({ ...selection }), signal, sourceRevision: project.revision });
        // The retained UI action closes only after the actual child/native/
        // artifact work settles; a retained cleanup debt replaces the
        // would-be clean success.
        return settleRoute(action, async () => {
          let artifact;
          if (selection.format === "docx" || selection.format === "pdf") {
            const tool = selection.format === "docx" ? "documents_create_word_document" : "documents_create_pdf";
            // The generator receives the exact title/paragraph/table fields
            // constructed from the captured transcript, not an unused content
            // property.  The action's composed signal covers the call.
            const paragraphs = documentParagraphs(metadata, action.selection.messages);
            const args = selection.format === "docx"
              ? { path: fileName, title: metadata.title, paragraphs, tables: [] }
              : { path: fileName, title: metadata.title, paragraphs };
            const result = await documents.execute(action, { tool, args, kind: "ui" }, action.signal);
            artifact = result.artifacts[0];
          } else {
            // The plain route stays outside Documents: the retained UI action
            // authenticates the artifact stage directly; no invocation or
            // signed permit is opened.
            const bytes = Buffer.from(selection.format === "md" ? markdownChatExport(metadata, selection.messages) : textChatExport(metadata, selection.messages));
            artifact = await publishOutput(action, fileName, selection.format === "md" ? "text/markdown" : "text/plain", bytes, project.revision);
          }
          let savedAs = false;
          if (selection.saveAs) {
            const saved = await nativeFiles.saveArtifact({ action, artifactId: artifact.id, fileName, signal: action.signal });
            savedAs = saved?.savedAs !== false;
            if (!savedAs) return { export: { downloadUrl: artifact.downloadUrl, fileName, savedAs } };
            await artifacts.extendHandoff(artifact.id);
          }
          if (selection.destination) await nativeFiles.shareFile({action,artifactId:artifact.id,fileName,destination:selection.destination,subject:reportSubject,signal:action.signal});
          if (selection.email) await nativeFiles.mailFile({ action, artifactId: artifact.id, fileName, subject: reportSubject, signal: action.signal });
          if (selection.addToProject) {
            const name = `memory-${stem}-${stamp}.md`;
            if (catalog.snapshot().sources.some((row) => row.ownerKind === "projects" && row.ownerId === selection.sourceProjectId && row.name === name)) fail("MIRA_EXPORT_NAME_CONFLICT");
            // Export-generated durable copies require destination absence: the
            // absence CAS is part of the same serialized source transaction,
            // never a separate snapshot check followed by replacement.
            await sources.publishNew({ ownerKind: "projects", ownerId: selection.sourceProjectId, name, body: Buffer.from(markdownMemory(metadata, selection.messages, selection.memoryType)),
              format: "text/markdown", origin: { kind: "export", projectId: project.id, portfolioId: null, memoryType: selection.memoryType }, typedMemory: selection.memoryType }, signal);
          }
          if (selection.portfolioId) {
            // Re-resolve the current portfolio immediately before the effect:
            // the membership that authorizes this durable shared copy must
            // still hold after any earlier export effect (generation,
            // artifact publication, memory copy) has run.
            const beforeEffect = catalog.snapshot();
            const name = `shared-${stem}-${stamp}.md`;
            if (beforeEffect.sources.some((row) => row.ownerKind === "portfolios" && row.ownerId === selection.portfolioId && row.name === name)) fail("MIRA_EXPORT_NAME_CONFLICT");
            const portfolio = beforeEffect.portfolios.find((row) => row.id === selection.portfolioId);
            if (!portfolio || !portfolio.projectIds.includes(project.id)) fail("MIRA_EXPORT_PORTFOLIO_STALE");
            await sources.publishNew({ ownerKind: "portfolios", ownerId: selection.portfolioId, name,
              body: Buffer.from(`${markdownMemory(metadata, selection.messages, selection.memoryType)}\n\nShared with portfolio: ${portfolio.name}\n`),
              format: "text/markdown", origin: { kind: "export", projectId: project.id, portfolioId: selection.portfolioId, memoryType: selection.memoryType }, typedMemory: selection.memoryType }, signal);
          }
          const receipt = {downloadUrl: artifact.downloadUrl, fileName, savedAs};
          if (selection.destinations) {
            // Durable copies are complete before the first external handoff.
            // A recipient failure never regenerates or replays earlier effects.
            const failed = [], uncertain = [], reasons = {};
            for (const destination of selection.destinations) {
              action.assertCurrent();
              live();
              try {
                const result = await nativeFiles.shareFile({action,artifactId:artifact.id,fileName,destination,subject:reportSubject,signal:action.signal});
                if (destination === "sheet" && result?.cancelled) receipt.cancelled = true;
                else if (result?.handedOff === false) failed.push(destination);
                else if (result?.handedOff !== true) uncertain.push(destination);
              } catch (error) {
                action.assertCurrent();
                live();
                if (error?.dispatched || error?.physicalSettlement || error?.code === "MIRA_DESKTOP_HANDOFF_UNCERTAIN") uncertain.push(destination);
                else {
                  failed.push(destination);
                  const code = error?.code ?? error?.message;
                  if (code === "MIRA_SHARE_ATTACHMENT") reasons[destination] = "attachment";
                  if (["MIRA_SHARE_UNAVAILABLE","MIRA_DESKTOP_MAIL_SPAWN_FAILED","MIRA_NATIVE_DIALOG_SPAWN_FAILED","MIRA_DESKTOP_HANDOFF_FAILED"].includes(code))
                    reasons[destination] = "launch";
                }
              }
            }
            receipt.failedDestinations = Object.freeze(failed);
            if (Object.keys(reasons).length) receipt.failureReasons = Object.freeze(reasons);
            if (uncertain.length) receipt.uncertainDestinations = Object.freeze(uncertain);
          }
          return Object.freeze({ export: Object.freeze(receipt) });
        });
      })());
      return work;
    },
    archive(kind, id, selection, signal) {
      // Archive generation is serialized through the owner's single
      // file-action slot; the queued body starts only after the previous
      // archive has fully settled.
      const work = track(archiveSlot.catch(() => {}).then(() => (async () => {
        live();
        if (!["projects", "portfolios", "libraries", "personas"].includes(kind) || typeof id !== "string" || !id || !plain(selection) || selection.destinations !== undefined ||
            !["zip", "tar.gz"].includes(selection.format) || !(selection.saveAs === true && (selection.destination === undefined || kind === "projects" && projectArchiveSaveTargets.includes(selection.destination)) || selection.saveAs === false && ["system","sheet",...archiveTargetIds].includes(selection.destination))) fail("MIRA_ARCHIVE_INVALID");
        const state = catalog.snapshot();
        const picked = pickedSources(TOKEN, sourceRecord, state, kind, id, selection);
        if (kind === "personas" && !picked) fail("MIRA_ARCHIVE_INVALID");
        if (picked) {
          if (!ownerRow(state, kind, id)) fail("MIRA_EXPORT_NOT_FOUND");
        } else if (kind === "projects") {
          if (typeof selection.includeSources !== "boolean" || !project(id, state)) fail("MIRA_EXPORT_NOT_FOUND");
          threadFacts(selection.threads, id);
          // Explicit subsets and complete snapshots both require live membership.
          threadSet(state, id, selection.threads.map((thread) => thread.id), selection.selectedThreads === true);
        } else if (kind === "portfolios") {
          const portfolio = state.portfolios.find((row) => row.id === id);
          if (!portfolio) fail("MIRA_EXPORT_NOT_FOUND");
          if (!Array.isArray(selection.projects) || typeof selection.includePortfolioSources !== "boolean") fail("MIRA_ARCHIVE_INVALID");
          const members = new Set();
          for (const member of selection.projects) {
            if (!plain(member) || !bool(member.threads) || !bool(member.sources) || (!member.threads && !member.sources)) fail("MIRA_ARCHIVE_INVALID");
            if (members.has(member.id)) fail("MIRA_ARCHIVE_INVALID");
            members.add(member.id);
            if (!portfolio.projectIds.includes(member.id)) fail("MIRA_EXPORT_MEMBERSHIP_STALE");
          }
          threadFacts(selection.threads, null);
          for (const thread of selection.threads) if (!selection.projects.some((member) => member.id === thread.projectId && member.threads)) fail("MIRA_ARCHIVE_MEMBERSHIP_STALE");
          // The exact membership-set comparison applies unconditionally:
          // with an empty canonical set the submitted set must be empty too.
          for (const member of selection.projects) if (member.threads) threadSet(state, member.id, selection.threads.filter((thread) => thread.projectId === member.id).map((thread) => thread.id));
        } else {
          const library = state.libraries.find((row) => row.id === id);
          if (!library) fail("MIRA_EXPORT_NOT_FOUND");
          if (!Array.isArray(selection.sourceNames) || new Set(selection.sourceNames).size !== selection.sourceNames.length) fail("MIRA_ARCHIVE_INVALID");
          const liveNames = new Set(state.sources.filter((row) => row.ownerKind === "libraries" && row.ownerId === id).map((row) => row.name));
          if (selection.sourceNames.some((name) => !liveNames.has(name))) fail("MIRA_ARCHIVE_SOURCE_STALE");
        }
        function project(projectId, current) { return current.projects.find((row) => row.id === projectId); }
        const exportedAt = new Date();
        const ownerFound = ownerRow(state, kind, id);
        const owner = Object.freeze({ name: ownerFound.name ?? ownerFound.title });
        const fileName = `${safeExportStem(owner.name)}-archive-${stampOf(exportedAt)}.${selection.format === "zip" ? "zip" : "tar.gz"}`;
        const action = createUiAction({ kind: "archive-export", selection: Object.freeze({ ...selection }), signal, maxOutputBytes: ARCHIVE_LIMIT });
        // The retained UI action closes only after the actual artifact/native
        // work settles; a retained cleanup debt replaces the would-be clean
        // success.
        return settleRoute(action, async () => {
          // The archive route stays outside Documents: source leases are read
          // once through the composed action signal, the selected archive is
          // built, and the retained UI action authenticates the artifact
          // publication directly.
          const entries = await archiveEntries(state, kind, id, selection, exportedAt, action, picked);
          const bytes = await documents.formats.archiveFormat.buildSelectiveArchive({ format: selection.format, entries });
          recheckSelection(catalog.snapshot(), state, kind, id, selection, picked);
          const artifact = await publishOutput(action, fileName, selection.format === "zip" ? "application/zip" : "application/gzip", bytes, null);
          return handoffArchive({selection, artifact, fileName, owner, action, nativeFiles, artifacts, live});
        });
      })()));
      archiveSlot = work.catch(() => {});
      return work;
    },
    // A view uses the existing extractor or original bytes with a current, scoped
    // lease. No native dispatch, export artifact or filesystem path.
    async previewSource({ path, ownerKind, ownerId, visual = false }, signal) {
      return track((async () => {
        live();
        const match = typeof path === "string" && path.match(TOKEN);
        if (!match) fail("MIRA_EXPORT_TOKEN_INVALID");
        const record = sourceRecord(catalog.snapshot(), { id: match[1], revision: Number(match[2]) });
        if (!record || record.ownerKind !== ownerKind || record.ownerId !== ownerId) fail("MIRA_EXPORT_TOKEN_STALE");
        const { name, bytes, format, revision, contentHash, id } = record;
        const action = createUiAction({ kind:"attachment-extraction", selection:Object.freeze({ name, bytes, format }),
          signal, sourceRevision:revision });
        return settleRoute(action, async () => {
          const input = await sources.acquire({ id, revision, contentHash }, action.signal);
          try {
            return await readSourceView({visual,format,name,input,action,documents,readLease});
          } finally { await input.release().catch(error => action.markCleanupDebt(error)); }
        });
      })());
    },
    async openSource({ path, location = false } = {}, signal) {
      const work = track((async () => {
        live();
        const match = typeof path === "string" ? path.match(TOKEN) : null;
        if (!match) fail("MIRA_EXPORT_TOKEN_INVALID");
        const record = sourceRecord(catalog.snapshot(), { id: match[1], revision: Number(match[2]) });
        if (!record) fail("MIRA_EXPORT_TOKEN_STALE");
        const action = createUiAction({ kind: location ? "source-location" : "source-open", selection: Object.freeze({ path }), signal, sourceRevision: record.revision });
        // The native open route stays outside Documents: the live token is the
        // only authority, the exact current lease is read once, qualified
        // bytes are published through the artifact owner, and the one native
        // handoff precedes the joined lease/action cleanup; a retained
        // cleanup debt replaces the would-be clean success.
        return settleRoute(action, async () => {
          const lease = await sources.acquire({ id: record.id, revision: record.revision, contentHash: record.contentHash }, action.signal);
          try {
            if (location) {
              // The acquire above verifies the actual file. No exported artifact.
              entries.get(action).sourceLease = lease;
              await nativeFiles.openFile({action, signal:action.signal});
              return Object.freeze({ok:true});
            }
            const artifact = await publishOutput(action, record.name, record.format, await readLease(lease, action.signal), record.revision);
            // R05-D: bind the exact published artifact to this action before
            // the native dispatch; the withArtifact root extension is the one
            // retention mutation (no second direct call).
            bindArtifactHandoff(action, { artifactId: artifact.id });
            await nativeFiles.openFile({ action, artifactId: artifact.id, fileName: record.name, signal: action.signal });
            return Object.freeze({ ok: true });
          } finally { await lease.release().catch((error) => action.markCleanupDebt(error)); }
        });
      })());
      return work;
    },
    async emailSource({ path, subject } = {}, signal) {
      const work = track((async () => {
        live();
        const match = typeof path === "string" ? path.match(TOKEN) : null;
        if (!match) fail("MIRA_EXPORT_TOKEN_INVALID");
        const record = sourceRecord(catalog.snapshot(), { id: match[1], revision: Number(match[2]) });
        if (!record) fail("MIRA_EXPORT_TOKEN_STALE");
        if (typeof subject !== "string" || !subject.length || subject.length > 1000 || /[\0\r\n]/.test(subject)) fail("MIRA_EXPORT_SUBJECT_INVALID");
        const action = createUiAction({ kind: "source-email", selection: Object.freeze({ path, subject }), signal, sourceRevision: record.revision });
        // Same closed route as the native open: no Documents, no fabricated
        // permit or model operation, one native handoff, joined cleanup; a
        // retained cleanup debt replaces the would-be clean success.
        return settleRoute(action, async () => {
          const lease = await sources.acquire({ id: record.id, revision: record.revision, contentHash: record.contentHash }, action.signal);
          try {
            const artifact = await publishOutput(action, record.name, record.format, await readLease(lease, action.signal), record.revision);
            // R05-D: same single retention mutation as source-open.
            bindArtifactHandoff(action, { artifactId: artifact.id });
            await nativeFiles.mailFile({ action, artifactId: artifact.id, fileName: record.name, subject, signal: action.signal });
            return Object.freeze({ ok: true });
          } finally { await lease.release().catch((error) => action.markCleanupDebt(error)); }
        });
      })());
      return work;
    },
    async extractAttachment({ name, body } = {}, signal) {
      const work = track((async () => {
        live();
        if (typeof name !== "string" || !name || name.length > 180 || name.includes("\0") || name.includes("/") || name.includes("\\") || name === "." || name === ".." || /[\u0000-\u001f\u007f]/.test(name)) fail("MIRA_EXPORT_INPUT_INVALID");
        const extension = name.slice(name.lastIndexOf(".")).toLowerCase();
        const format = ATTACHMENT_FORMATS.get(extension);
        if (!format) fail("MIRA_EXPORT_INPUT_INVALID");
        if (!Buffer.isBuffer(body) || !body.byteLength || body.byteLength > 64 * 1024 * 1024) fail("MIRA_EXPORT_INPUT_TOO_LARGE");
        const action = createUiAction({ kind: "attachment-extraction", selection: Object.freeze({ name, bytes: body.byteLength, format }), signal, sourceRevision: null });
        let released = false;
        const lease = Object.freeze({ source: null, bytes: body.byteLength, sha256: createHash("sha256").update(body).digest("hex"),
          openRead: () => { if (released) fail("MIRA_EXPORT_ACTION_STALE"); const stream = Readable.from([body]); stream.once("close", () => {}); return stream; },
          assertCurrent: () => { action.assertCurrent(); },
          release: async () => { released = true; } });
        return settleRoute(action, async () => {
          try {
            const result = await documents.extract(action, { input: lease, name }, action.signal);
            return Object.freeze({ text: result.text, extraction: result.extraction, format });
          } finally { await lease.release(); }
        });
      })());
      return work;
    },
    locationRef(action) {
      const lease = entries.get(action)?.sourceLease;
      if (!lease) fail("MIRA_EXPORT_ACTION_STALE");
      action.assertCurrent();
      lease.assertCurrent();
      return lease.source.contentRef;
    },
    resolveAction(ref, { cleanup = false } = {}) {
      // Cleanup mode authenticates the exact retained operation identity and
      // incarnation even after the ordinary live/source/cancel guards fail;
      // it grants no new reads, effects or ready publication.
      if (cleanup) assertIncarnation(); else live();
      const capability = typeof ref === "string" ? actions.get(ref) : workLedger.get(ref);
      if (!capability) fail("MIRA_EXPORT_ACTION_STALE");
      if (!cleanup) capability.assertCurrent();
      return capability;
    },
    async extendArtifactHandoff(action, { artifactId } = {}) {
      // E-HANDOFF — trusted internal retention seam: resolves the originally
      // retained operation identity without re-entering assertCurrent, extends
      // the same artifacts owner, and retains exact cleanup debt on failure.
      if (typeof artifactId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(artifactId)) fail("MIRA_EXPORT_INPUT_INVALID");
      const capability = typeof action === "string" ? actions.get(action) : workLedger.get(action);
      if (!capability) fail("MIRA_EXPORT_ACTION_STALE");
      if (entries.get(capability).boundArtifactId !== artifactId) fail("MIRA_EXPORT_INPUT_INVALID");
      try {
        await track(artifacts.extendHandoff(artifactId));
      } catch (extensionError) {
        try { capability.markCleanupDebt(extensionError); }
        catch (notification) { extensionError.cleanupErrors = [...(Array.isArray(extensionError.cleanupErrors) ? extensionError.cleanupErrors : []), notification]; }
        throw extensionError;
      }
    },
    beginRetire() {
      retiring = true;
      for (const entry of entries.values()) if (!entry.controller.signal.aborted) entry.controller.abort(Object.assign(new Error("MIRA_EXPORTS_RETIRED"), { code: "MIRA_EXPORTS_RETIRED" }));
    },
    async quiesce() {
      await Promise.allSettled([...pending]);
      for (const entry of entries.values()) if (entry.debt) throw entry.debt;
    },
  });
}
