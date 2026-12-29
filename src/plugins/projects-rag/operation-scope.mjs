import { createHash, randomBytes as nativeRandomBytes } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, rm } from "node:fs/promises";
import { join, basename } from "node:path";
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";
import { manifestDigest, ordinaryArgumentsDigest, mintPermit } from "./documents/operation-permit.mjs";
import { validateInputManifest } from "./documents/input-manifest.mjs";

const ID = /^[0-9a-f]{32}$/;
const MAX_INPUT = 64 * 1024 * 1024;
const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const freeze = (value) => Object.freeze(value);
const id = (randomBytes) => randomBytes(16).toString("hex");
const safeBase = (name) => {
  if (typeof name !== "string") fail("MIRA_DOCUMENT_SCOPE_INPUT_INVALID");
  const value = basename(name).replace(/[^A-Za-z0-9._ -]/g, "_").slice(0, 180);
  if (!value || value === "." || value === "..") fail("MIRA_DOCUMENT_SCOPE_INPUT_INVALID");
  return value;
};
const outputParts = (relativePath) => {
  if (typeof relativePath !== "string" || !relativePath.startsWith("outputs/")) fail("MIRA_DOCUMENT_SCOPE_OUTPUT_INVALID");
  const parts = relativePath.slice(8).split("/");
  if (!parts.length || parts.some((part) => !/^[A-Za-z0-9][A-Za-z0-9._ -]*$/.test(part))) fail("MIRA_DOCUMENT_SCOPE_OUTPUT_INVALID");
  return parts;
};
const deadline = (parent, kind, now) => {
  const admitted = now();
  if (!Number.isFinite(admitted)) fail("MIRA_DOCUMENT_SCOPE_DEADLINE_INVALID");
  const local = admitted + 300000;
  if (!Number.isSafeInteger(Math.floor(local))) fail("MIRA_DOCUMENT_SCOPE_DEADLINE_INVALID");
  const inherited = parent.effectiveDeadlineAtMonotonic;
  if (kind === "tool" && (!Number.isFinite(inherited) || inherited <= admitted)) fail("MIRA_DOCUMENT_SCOPE_EXPIRED");
  if (kind !== "tool" && (!Number.isFinite(inherited) || inherited <= admitted)) return local;
  return Math.min(local, inherited);
};
async function copyInput({ scope, path, viewName, lease, randomBytes }) {
  if (typeof viewName !== "string" || !viewName || !lease || typeof lease.openRead !== "function" ||
      typeof lease.assertCurrent !== "function" || typeof lease.bytes !== "number" || lease.bytes < 0 || lease.bytes > MAX_INPUT ||
      !/^[0-9a-f]{64}$/.test(lease.sha256) || (lease.source !== null && (typeof lease.source !== "object" || typeof lease.source.name !== "string")) ) fail("MIRA_DOCUMENT_SCOPE_INPUT_INVALID");
  scope.assertCurrent(); lease.assertCurrent();
  const leaf = safeBase(lease.source ? lease.source.name : viewName); const token = id(randomBytes);
  const relativePath = `inputs/${token}/${leaf}`, directory = join(path, "inputs", token), target = join(directory, leaf);
  await mkdir(directory, { recursive: false, mode: 0o700 });
  const hash = createHash("sha256"); let bytes = 0;
  const source = await lease.openRead();
  source.on("data", (chunk) => { bytes += chunk.byteLength; hash.update(chunk); if (bytes > MAX_INPUT) source.destroy(Object.assign(new Error("MIRA_DOCUMENT_SCOPE_INPUT_INVALID"), { code: "MIRA_DOCUMENT_SCOPE_INPUT_INVALID" })); });
  try { await pipeline(source, createWriteStream(target, { flags: "wx", mode: 0o600 })); }
  catch (error) { await rm(directory, { recursive: true, force: true }); throw error; }
  scope.assertCurrent(); lease.assertCurrent();
  if (bytes !== lease.bytes || hash.digest("hex") !== lease.sha256) { await rm(directory, { recursive: true, force: true }); fail("MIRA_DOCUMENT_SCOPE_INPUT_INVALID"); }
  return freeze({ viewName, relativePath, bytes, sha256: lease.sha256, sourceRevision: lease.source ? lease.source.revision : null });
}

// The only owner of Documents operation roots and the per-launch signing key.
export function createOperationScopes({ root, incarnation, assertIncarnation, retirementSignal, catalog, sources,
  resolveRun, resolveSourceWork, resolveUiAction, randomBytes = nativeRandomBytes, now = performance.now.bind(performance), hrtime = process.hrtime.bigint } = {}) {
  if (typeof root !== "string" || !root || typeof incarnation !== "string" || !incarnation || typeof assertIncarnation !== "function" ||
      !catalog || typeof catalog.capture !== "function" || !sources || typeof sources.acquire !== "function" ||
      typeof resolveRun !== "function" || typeof resolveSourceWork !== "function" || typeof resolveUiAction !== "function" ||
      typeof randomBytes !== "function" || typeof now !== "function" || typeof hrtime !== "function") fail("MIRA_DOCUMENT_SCOPE_INVALID");
  let retiring = false, prepared = null; const live = new Map(), pending = new Set();
  const assertLive = () => { if (retiring) fail("MIRA_DOCUMENT_SCOPE_RETIRED"); retirementSignal?.throwIfAborted(); assertIncarnation(); };
  const resolve = (kind, ref) => {
    const parent = kind === "tool" ? resolveRun(ref) : kind === "source" ? resolveSourceWork(ref) : kind === "ui" ? resolveUiAction(ref) : null;
    if (!parent || typeof parent.assertCurrent !== "function" || typeof parent.trackEffect !== "function" || typeof parent.markCleanupDebt !== "function" ||
        typeof parent.operationId !== "string" || !(parent.signal instanceof AbortSignal)) fail("MIRA_DOCUMENT_SCOPE_PARENT_INVALID");
    return parent;
  };
  // Metadata-only admission for the listing tool: the lease facts are
  // validated exactly as for a materialized copy, but no descriptor is
  // opened and no input bytes are copied; the reserved path is never
  // created and the service lists from manifest metadata alone.
  function metadataEntry(scope, entry, randomBytes) {
    const { viewName, lease } = entry;
    if (typeof viewName !== "string" || !viewName || !lease || typeof lease.assertCurrent !== "function" ||
        typeof lease.bytes !== "number" || lease.bytes < 0 || lease.bytes > MAX_INPUT ||
        !/^[0-9a-f]{64}$/.test(lease.sha256) || (lease.source !== null && (typeof lease.source !== "object" || typeof lease.source.name !== "string"))) fail("MIRA_DOCUMENT_SCOPE_INPUT_INVALID");
    scope.assertCurrent(); lease.assertCurrent();
    const leaf = safeBase(lease.source ? lease.source.name : viewName); const token = id(randomBytes);
    return freeze({ viewName, relativePath: `inputs/${token}/${leaf}`, bytes: lease.bytes, sha256: lease.sha256, sourceRevision: lease.source ? lease.source.revision : null });
  }
  async function prepareInputs(scope, path, record, entries, materialize) {
    if (!Array.isArray(entries) || new Set(entries.map((entry) => entry?.viewName)).size !== entries.length) fail("MIRA_DOCUMENT_SCOPE_INPUT_INVALID");
    const inputs = [];
    for (const entry of entries) inputs.push(materialize ? await copyInput({ scope, path, ...entry, randomBytes }) : metadataEntry(scope, entry, randomBytes));
    const manifest = { v: 1, operationId: scope.operationId, inputs };
    const checked = validateInputManifest(manifest, scope.operationId);
    const file = join(path, "input-manifest.json");
    await open(file, "wx", 0o600).then(async (handle) => { try { await handle.writeFile(JSON.stringify(checked.manifest)); await handle.sync(); } finally { await handle.close(); } });
    scope.assertCurrent();
    return freeze({ ...checked, async readOutput(relativePath) {
      scope.assertCurrent(); const parts = outputParts(relativePath); let directory = record.outputDirectory, child;
      try {
        for (const part of parts.slice(0, -1)) { child = await open(`/proc/self/fd/${directory.fd}/${part}`, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); if (directory !== record.outputDirectory) await directory.close(); directory = child; child = null; }
        const handle = await open(`/proc/self/fd/${directory.fd}/${parts.at(-1)}`, constants.O_RDONLY | constants.O_NOFOLLOW);
        try { const stat = await handle.stat(); if (!stat.isFile() || stat.size > MAX_INPUT) fail("MIRA_DOCUMENT_SCOPE_OUTPUT_INVALID"); const bytes = await handle.readFile(); scope.assertCurrent(); return Buffer.from(bytes); }
        finally { await handle.close(); }
      // An owned intermediate descriptor whose close actually failed is
      // cleanup debt: it escapes and the output is not verified clean.
      } finally { if (directory !== record.outputDirectory) await directory.close(); }
    } });
  }
  function begin({ kind, ref, toolName, args, signal } = {}) {
    assertLive(); if (!prepared || !["tool", "source", "ui"].includes(kind) || typeof toolName !== "string" || !plain(args)) fail("MIRA_DOCUMENT_SCOPE_INVALID");
    const parent = resolve(kind, ref); parent.assertCurrent();
    const operationId = id(randomBytes), until = deadline(parent, kind, now), controller = new AbortController();
    const signals = [signal, parent.signal, retirementSignal].filter((value) => value instanceof AbortSignal);
    // A minted index read has no outputs. Join its response on orderly
    // retirement; the app signal, deadline and ordinary cancels still abort.
    let dispatched = false;
    const draining = () => dispatched && parent.isRetirement?.(parent.signal.reason);
    const abort = (event) => {
      if (event?.target === parent.signal && draining()) return;
      controller.abort(event?.target?.reason ?? signal?.reason ?? parent.signal.reason ?? retirementSignal?.reason);
    };
    for (const candidate of signals) candidate.addEventListener("abort", abort, { once: true });
    if (signals.some((candidate) => candidate.aborted)) abort();
    const timer = setTimeout(() => controller.abort(Object.assign(new Error("MIRA_DOCUMENT_SCOPE_EXPIRED"), { code: "MIRA_DOCUMENT_SCOPE_EXPIRED" })), Math.max(0, until - now()));
    const record = { controller, parent, draining, path: join(root, operationId), timer, finished: false, finishing: null, debt: null, work: new Set() };
    const scope = freeze({ operationId, parentOperationId: parent.operationId, signal: controller.signal,
      assertCurrent() { assertLive(); if (record.finished || controller.signal.aborted) fail(controller.signal.aborted ? "MIRA_DOCUMENT_SCOPE_EXPIRED" : "MIRA_DOCUMENT_SCOPE_SETTLED"); parent.assertCurrent(); },
      track(work) { if (!work || typeof work.then !== "function") fail("MIRA_DOCUMENT_SCOPE_INVALID"); const tracked = parent.trackEffect(work); record.work.add(tracked); tracked.finally(() => record.work.delete(tracked)).catch(() => {}); return tracked; },
      markCleanupDebt(error) { if (!record.debt) record.debt = error ?? new Error("MIRA_DOCUMENT_SCOPE_CLEANUP_DEBT"); parent.markCleanupDebt(record.debt); },
      async prepareInputs(entries) {
        let selected = entries;
        if (selected === undefined) {
          if (typeof parent.selectDocumentInputs !== "function") fail("MIRA_DOCUMENT_SCOPE_INPUT_INVALID");
          selected = await scope.track(parent.selectDocumentInputs({ toolName, args, signal: controller.signal }));
        }
        // The scoped listing is metadata-only; every other tool materializes
        // its admitted inputs before the private call.
        scope.assertCurrent(); return prepareInputs(scope, record.path, record, selected, toolName !== "documents_list_documents");
      },
      mint({ toolName: name = toolName, args: ordinary = args, inputManifestSha256 } = {}) {
        scope.assertCurrent(); if (name !== toolName || !/^[0-9a-f]{64}$/.test(inputManifestSha256)) fail("MIRA_DOCUMENT_SCOPE_INVALID");
        const remaining = Math.floor(until - now()); if (!Number.isSafeInteger(remaining) || remaining <= 0) fail("MIRA_DOCUMENT_SCOPE_EXPIRED");
        const base = hrtime(); if (typeof base !== "bigint" || base < 0n) fail("MIRA_DOCUMENT_SCOPE_CLOCK_INVALID");
        dispatched = kind === "source" && name === "documents_read_document";
        return mintPermit({ secret: prepared.secret, clock: hrtime, payload: { v: 1, launcherEpoch: prepared.launcherEpoch, operationId, invocationId: id(randomBytes), toolName: name,
          argumentsSha256: ordinaryArgumentsDigest(ordinary), inputManifestSha256, expiresAt: (base + BigInt(remaining) * 1000000n).toString(), effectClass: kind === "tool" ? "tool-call" : "user-file-action" } });
      },
      resolveArtifactOperation(idValue) {
        if (idValue !== parent.operationId || record.finished) fail("MIRA_DOCUMENT_SCOPE_ARTIFACT_UNAVAILABLE");
        return freeze({ owner: "projects-rag", operationId: parent.operationId, sourceRevision: parent.sourceRevision ?? null,
          references: parent.references ?? [], maxOutputBytes: Number.isSafeInteger(parent.maxOutputBytes) ? parent.maxOutputBytes : MAX_INPUT, assertCurrent: scope.assertCurrent,
          assertWritersSettled() { if (record.work.size) fail("MIRA_DOCUMENT_SCOPE_WRITERS_ACTIVE"); } });
      },
      assertArtifact(idValue) { if (idValue !== parent.operationId) fail("MIRA_DOCUMENT_SCOPE_ARTIFACT_UNAVAILABLE"); scope.assertCurrent(); },
      finish() {
        if (record.finished) return Promise.resolve();
        if (record.finishing) return record.finishing;
        record.finishing = (async () => {
          clearTimeout(timer); for (const candidate of signals) candidate.removeEventListener("abort", abort);
          await Promise.allSettled([...record.work]);
          // Retain failed operations on disk, not their open directory handles.
          try { await record.outputDirectory?.close(); }
          catch (error) { if (!record.debt) scope.markCleanupDebt(error); }
          if (record.debt) throw record.debt;
          try { await rm(record.path, { recursive: true, force: true }); }
          catch (error) { scope.markCleanupDebt(error); throw error; }
          record.finished = true; live.delete(operationId);
        })();
        return record.finishing;
      },
    });
    // A failed setup owns its physical release: the partially created tree
    // (only what this call created) and the acquired output descriptor are
    // joined before the rejection reaches the caller; the live record is
    // removed only when cleanup is physically proved, otherwise the exact
    // cleanup debt keeps the operation owner-visible at quiescence.
    const setup = (async () => {
      let created = false;
      try {
        await mkdir(record.path, { recursive: false, mode: 0o700 }); created = true;
        await mkdir(join(record.path, "inputs"), { mode: 0o700 });
        await mkdir(join(record.path, "outputs"), { mode: 0o700 });
        record.outputDirectory = await open(join(record.path, "outputs"), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
        scope.assertCurrent();
        return scope;
      } catch (error) {
        clearTimeout(timer); for (const candidate of signals) candidate.removeEventListener("abort", abort);
        // The failed setup owns its physical cleanup: every acquired
        // descriptor and the exact operation tree are joined, and the live
        // record is deleted only after cleanup is physically proved.  A
        // failed close or tree removal retains its exact cleanup debt so
        // quiescence cannot report clean, while the original setup failure
        // stays the primary semantic error.
        const cleanupFailures = [];
        if (record.outputDirectory) {
          try { await record.outputDirectory.close(); }
          catch (closeError) { cleanupFailures.push(closeError); }
        }
        if (created) {
          try { await rm(record.path, { recursive: true, force: true }); }
          catch (removeError) { cleanupFailures.push(removeError); }
        }
        if (cleanupFailures.length) {
          const cleanupError = cleanupFailures.length === 1 ? cleanupFailures[0]
            : Object.assign(new AggregateError(cleanupFailures, "MIRA_DOCUMENT_SCOPE_CLEANUP_DEBT"), { code: "MIRA_DOCUMENT_SCOPE_CLEANUP_DEBT" });
          scope.markCleanupDebt(cleanupError);
        } else {
          live.delete(operationId);
        }
        throw error;
      }
    })();
    live.set(operationId, { record, scope, setup }); pending.add(setup); setup.finally(() => pending.delete(setup)).catch(() => {}); return setup;
  }
  return freeze({
    async prepare() { assertLive(); if (prepared) return prepared; await mkdir(root, { recursive: true, mode: 0o700 }); prepared = freeze({ launcherEpoch: id(randomBytes), secret: Buffer.from(randomBytes(32)), root }); return prepared; },
    begin,
    resolveArtifactOperation(operationId, { cleanup = false } = {}) {
      // In cleanup mode the ordinary live guard (and the owner's incarnation
      // check inside it) is bypassed, so authenticate the incarnation here.
      if (cleanup) assertIncarnation();
      const matches = [...live.values()].filter(({ record }) => record.parent.operationId === operationId);
      if (matches.length === 1) return matches[0].scope.resolveArtifactOperation(operationId);
      // A retained UI action without a live Documents scope is itself the
      // artifact operation: exact identity, currentness and writer settlement
      // are the action's own.  Cleanup mode authenticates the exact retained
      // operation identity and incarnation even after the ordinary
      // live/source/cancel guards fail; it grants no new reads, effects or
      // ready publication.
      let action;
      try { action = resolveUiAction(operationId, { cleanup }); } catch (error) { if (error?.code) throw error; action = null; }
      if (!action || action.operationId !== operationId || typeof action.assertWritersSettled !== "function") fail("MIRA_DOCUMENT_SCOPE_ARTIFACT_UNAVAILABLE");
      if (!cleanup) { assertIncarnation(); action.assertCurrent(); }
      return freeze({ owner: "projects-rag", operationId, sourceRevision: action.sourceRevision ?? null,
        references: action.references ?? [], maxOutputBytes: Number.isSafeInteger(action.maxOutputBytes) ? action.maxOutputBytes : MAX_INPUT,
        assertCurrent: () => action.assertCurrent(), assertWritersSettled: () => action.assertWritersSettled() });
    },
    assertArtifact(operationId) {
      const matches = [...live.values()].filter(({ record }) => record.parent.operationId === operationId);
      if (matches.length !== 1) fail("MIRA_DOCUMENT_SCOPE_ARTIFACT_UNAVAILABLE"); return matches[0].scope.assertArtifact(operationId);
    },
    beginRetire() { retiring = true; for (const { record } of live.values()) if (!record.draining()) record.controller.abort(new Error("MIRA_DOCUMENT_SCOPE_RETIRED")); },
    async quiesce() {
      const setup = await Promise.allSettled([...pending]);
      const finished = await Promise.allSettled([...live.values()].map(({ scope }) => scope.finish()));
      const failure = [...setup, ...finished].find((result) => result.status === "rejected");
      if (failure) throw failure.reason;
    },
  });
}
