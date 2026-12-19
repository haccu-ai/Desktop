import { contention, acquireIndexEmbedding, deferredAdmission } from "./index-admission.mjs";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readFile, readdir, rm, lstat, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicReplaceFile } from "../../lib/atomic-file.mjs";
import { chunkText, splitChunk } from "./chunks.mjs";

const SCHEMA = 1;
const CHUNK_POLICY = "p4-360-60-v1";
const BATCH = 16;
const MAX_CHUNKS = 100000;
const MAX_BYTES = 256 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, keys) => plain(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const keyOf = (identity) => `${identity.id}\u0000${identity.revision}\u0000${identity.contentHash}`;
const vector = (value) => Array.isArray(value) && value.length === 384 && value.every(Number.isFinite);
const validIdentity = (identity) => plain(identity) && UUID.test(identity.id) && Number.isSafeInteger(identity.revision) && identity.revision >= 1 && /^[0-9a-f]{64}$/.test(identity.contentHash);
const validChunk = (chunk) => exact(chunk, ["id", "location", "text", "terms", "embedding"]) &&
  typeof chunk.id === "string" && chunk.id.length === 24 &&
  (chunk.location === null || typeof chunk.location === "string") &&
  typeof chunk.text === "string" && chunk.text.length > 0 &&
  Array.isArray(chunk.terms) && chunk.terms.every((term) => typeof term === "string") &&
  (chunk.embedding === null || vector(chunk.embedding));
// The complete extraction envelope law (mirrored from the documents
// extraction owner): bounded lowercase format, boolean truncation, bounded
// integer page facts (pagesProcessed never above totalPages), the closed
// truncation reasons, and the closed language set.
const validExtraction = (value) => value === null || exact(value, ["format", "totalPages", "pagesProcessed", "truncated", "reason", "language"]) &&
  /^[a-z0-9-]{1,32}$/.test(value.format) && typeof value.truncated === "boolean" &&
  (value.totalPages === null || Number.isSafeInteger(value.totalPages) && value.totalPages > 0) &&
  (value.pagesProcessed === null || Number.isSafeInteger(value.pagesProcessed) && value.pagesProcessed >= 0) &&
  (value.totalPages === null || value.pagesProcessed === null || value.pagesProcessed <= value.totalPages) &&
  (value.reason === null || value.reason === "page_limit" || value.reason === "text_limit") &&
  (value.language === null || value.language === "eng");
const validRecord = (record) => exact(record, ["schema", "source", "embedding", "status", "error", "extraction", "chunks", "updatedAt"]) &&
  record.schema === SCHEMA && exact(record.source, ["id", "revision", "contentHash"]) && validIdentity(record.source) &&
  exact(record.embedding, ["model", "modelSha256", "chunkPolicy"]) && typeof record.embedding.model === "string" &&
  (record.embedding.modelSha256 === null || /^[0-9a-f]{64}$/.test(record.embedding.modelSha256)) && record.embedding.chunkPolicy === CHUNK_POLICY &&
  ["queued", "indexing", "ready", "error"].includes(record.status) &&
  (record.error === null || typeof record.error === "string") && validExtraction(record.extraction) &&
  Array.isArray(record.chunks) && record.chunks.length <= MAX_CHUNKS && record.chunks.every(validChunk) &&
  (record.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text), 0) <= MAX_BYTES) &&
  ((record.status === "ready" && record.extraction && vectorLikeAll(record.chunks)) || (record.status !== "ready" && record.extraction === null && !record.chunks.length)) &&
  Number.isSafeInteger(record.updatedAt);
const vectorLikeAll = (chunks) => chunks.every((chunk) => vector(chunk.embedding));

// Serial source-index owner.  Derived records are per-source disposable files
// under the trusted indexes namespace; publication is revision-checked through
// the catalog mutation owner so stale work can never commit.
export function createIndexService({ root, catalog, sources, extract, acquireEmbedding, assertIncarnation = () => {}, retirementSignal, busyRecoveryMs = 30000 } = {}) {
  if (typeof root !== "string" || !root || !catalog || typeof catalog.withCurrentSources !== "function" || typeof catalog.snapshot !== "function" ||
      !sources || typeof sources.acquire !== "function" || typeof extract !== "function" || typeof acquireEmbedding !== "function" ||
      typeof assertIncarnation !== "function") fail("MIRA_INDEX_INVALID");
  let initialized = false, activated = false, retiring = false, pumping = false, selected = null, updatedAt = 0;
  // O28: ready records a backup restore offers, by content hash (offerReady).
  const offers = new Map();
  const derived = new Map();
  const queued = [];
  const queuedKeys = new Set();
  const ledger = new Map();
  const pending = new Set();
  const debts = new Set();
  // Exact staged FileHandles whose physical close remains unproved (a
  // non-EBADF close rejection): the descriptor capability stays owner-
  // retained — merely unlinking the temp pathname is not settlement.
  const stagedCloses = new Set();
  const writeChain = new Map();
  let active = null;
  let retirementReason, reading;
  const recovery = deferredAdmission({ busyRecoveryMs, keyOf, currentSource: identity => currentSource(identity),
    read: id => derived.get(id), enqueue: identity => api.enqueue(identity) });
  const live = () => { if (retiring) fail("MIRA_INDEX_RETIRED"); retirementSignal?.throwIfAborted(); assertIncarnation(); };
  // A settled ordinary work — in particular a settled semantic indexing
  // failure that durably recorded its error and cleared its slot — is not
  // cleanup debt: only work still pending at quiescence and retained physical
  // cleanup debt (the debts set) can fail a clean owner.
  const track = (work) => {
    pending.add(work); work.finally(() => pending.delete(work)).catch(() => {});
    return work;
  };
  const currentSource = (identity) => catalog.snapshot().sources.find((row) => row.id === identity.id && row.revision === identity.revision && row.contentHash === identity.contentHash) ?? null;
  const file = (identity) => join(root, `${identity.id}.json`);
  // Derived files are written through a per-source chain so concurrent
  // status writes and publications cannot interleave atomic readbacks.
  const chainWrite = (identity, writer) => {
    const previous = writeChain.get(identity.id) ?? Promise.resolve();
    const next = previous.then(writer);
    writeChain.set(identity.id, next.catch(() => {}));
    return next;
  };
  const syncDir = async (directory) => {
    const fd = await open(directory, constants.O_RDONLY);
    try { await fd.sync(); } finally { await fd.close(); }
  };
  const writeDerived = (identity, record) => chainWrite(identity, async () => {
    const bytes = Buffer.from(`${JSON.stringify(record)}\n`);
    await atomicReplaceFile(file(identity), bytes);
    derived.set(identity.id, record);
  });
  // READY publication: the complete derived record is built in a temporary
  // owned index file, synced and closed, then that exact staged result is
  // atomically published (rename + directory sync) under the catalog
  // exclusion.  From creation, the temp is owner-tracked staged state under
  // one cleanup boundary: any pre-publication failure (write, sync, close)
  // or publication failure removes the exact temp after its descriptor is
  // joined, a failed removal is retained index cleanup debt reported by
  // quiesce(), and the original semantic failure stays primary.
  const persist = (record, capability) => chainWrite(record.source, async () => {
    const tmp = join(root, `${record.source.id}.${randomUUID()}.tmp`);
    const bytes = Buffer.from(`${JSON.stringify(record)}\n`);
    try {
      const handle = await open(tmp, "wx", 0o600);
      // The staged descriptor is owner-tracked until its physical close
      // settles: a close rejection is cleanup debt — the descriptor may
      // remain physically open/unproved even though the temp pathname can
      // still be removed.  When an earlier stage already failed, that error
      // stays primary and the close failure is retained separately through
      // markCleanupDebt; when the close is the only failure it is the
      // attempt's semantic failure and is likewise retained as debt.
      let closeError = null;
      try { await handle.writeFile(bytes); await handle.sync(); }
      finally {
        try { await handle.close(); }
        catch (error) {
          // EBADF is the already-closed descriptor: physical settlement is
          // proved, no debt, no retained capability, and the attempt may
          // proceed to publication.  Any other rejection keeps the exact
          // staged FileHandle owner-retained with its close unproved and
          // its exact failure retained as cleanup debt — marked here, in
          // the finally, so an earlier-stage failure keeps its own error
          // primary while the close debt is still retained.
          if (error?.code !== "EBADF") {
            closeError = error;
            stagedCloses.add(handle);
            capability.markStagedUnproved();
            capability.markCleanupDebt(closeError);
          }
        }
      }
      if (closeError) throw closeError;
      await catalog.withCurrentSources([record.source], async () => {
        if (active && keyOf(active.identity) !== keyOf(record.source)) fail("MIRA_INDEX_ATTEMPT_STALE");
        // Recheck the exact attempt's ledger slot and controller immediately
        // before the atomic READY publication: a cancelled or retired attempt
        // cannot publish.
        if (ledger.get(capability) !== capability || capability.signal.aborted) fail("MIRA_INDEX_ATTEMPT_STALE");
        await rename(tmp, file(record.source));
        await syncDir(root);
      });
      derived.set(record.source.id, record);
    } catch (error) {
      try { await rm(tmp, { force: true }); }
      catch (removeError) { capability.markCleanupDebt(removeError); }
      throw error;
    }
  });
  async function embedChunks(chunks, signal, markCleanupDebt) {
    // One use per nonempty admitted attempt: the selected artifact facts and
    // the physical lease are owned here and released in the exact finally.
    const use = await acquireIndexEmbedding(acquireEmbedding, signal);
    try {
      const output = [];
      async function batch(items) {
        try {
          const values = await use.embed(items.map((chunk) => chunk.text), { signal });
          for (let index = 0; index < items.length; index += 1)
            output.push({ id: items[index].id, location: items[index].location, text: items[index].text, terms: items[index].terms, embedding: values[index] });
        } catch (error) {
          if (error.code !== "MIRA_EMBEDDING_OVERFLOW") throw error;
          // Only the client's retained singleton association authorizes the
          // split: the batch-relative failed index plus the successfully
          // completed ordered prefix vectors.
          if (!error.overflow || !Number.isSafeInteger(error.overflow.index) || !Array.isArray(error.overflow.prefix) ||
              error.overflow.index < 0 || error.overflow.index >= items.length || error.overflow.prefix.length !== error.overflow.index)
            fail("MIRA_INDEX_OVERFLOW_SPLIT_FAILED");
          // Retain the completed prefix vectors for their original chunk
          // IDs; a successful prefix is never replayed.
          for (let index = 0; index < error.overflow.index; index += 1)
            output.push({ id: items[index].id, location: items[index].location, text: items[index].text, terms: items[index].terms, embedding: error.overflow.prefix[index] });
          // Split only the offending singleton with the retained
          // midpoint/codepoint-safe algorithm; every child keeps
          // source/location and gets a recomputed ID.  An empty or
          // unsplittable child terminates the attempt.
          const children = splitChunk(items[error.overflow.index]);
          if (!children.length) fail("MIRA_INDEX_OVERFLOW_SPLIT_FAILED");
          for (const child of children) await batch([child]);
          // The untouched suffix follows the children in deterministic
          // final traversal order; the failed item itself is never
          // re-requested identically.
          if (error.overflow.index + 1 < items.length) await batch(items.slice(error.overflow.index + 1));
        }
      }
      for (let offset = 0; offset < chunks.length; offset += BATCH) await batch(chunks.slice(offset, offset + BATCH));
      return { chunks: output, identity: { id: use.modelArtifact.id, sha256: use.modelArtifact.sha256 } };
    } finally {
      try { await use.release(); } catch (debt) { markCleanupDebt(debt); }
    }
  }
  async function runAttempt(identity, record) {
    const attemptId = randomUUID();
    const controller = new AbortController();
    const work = track((async () => {
      // Reserve the exact ledger/active identity before any asynchronous
      // source/input acquisition: the admitted attempt is fenced from
      // conflicting successors from the moment of admission.
      const works = new Set();
      const debtCell = { error: null };
      const stagedCell = { unproved: false };
      let lease = null, leaseReleased = false;
      const capability = Object.freeze({ kind: "source", operationId: attemptId, signal: controller.signal, sourceRevision: identity.revision,
        references: Object.freeze([{ kind: "source", id: identity.id }]), maxOutputBytes: 64 * 1024 * 1024,
        isRetirement(reason) { return Boolean(retirementReason) && reason === retirementReason; },
        assertCurrent() { if (ledger.get(capability) !== capability || controller.signal.aborted) fail("MIRA_INDEX_ATTEMPT_STALE"); if (lease) lease.assertCurrent(); },
        trackEffect(candidate) { works.add(candidate); candidate.finally(() => works.delete(candidate)).catch(() => {}); return candidate; },
        markCleanupDebt(error) {
          // Debt is recorded in a mutable cell, never on the frozen capability:
          // a failed recording must not replace the error it owns.
          if (!debtCell.error) { debtCell.error = error ?? Object.assign(new Error("MIRA_INDEX_CLEANUP_DEBT"), { code: "MIRA_INDEX_CLEANUP_DEBT" }); debts.add(debtCell.error); }
        },
        markStagedUnproved() { stagedCell.unproved = true; },
        stagedSettlementUnproved() { return stagedCell.unproved; } });
      ledger.set(capability, capability);
      try {
        // 67F-01: while the active attempt of this same source still has a
        // staged descriptor whose physical close settlement is unproved,
        // that attempt remains the active owner: a same-identity successor
        // must not supersede it or reach READY while the prior physical
        // cleanup is unresolved.  The check is synchronous and precedes the
        // active reservation, so the retained slot survives the blocked
        // successor (whose own finally then clears only its own ledger
        // entry, never the retained active ownership).
        if (active?.identity.id === identity.id && active.capability.stagedSettlementUnproved())
          fail("MIRA_INDEX_STAGED_SETTLEMENT_UNPROVED");
        active = { identity, record, controller, capability, works };
        lease = await sources.acquire({ id: identity.id, revision: identity.revision, contentHash: identity.contentHash }, controller.signal);
        await writeDerived(identity, { schema: SCHEMA, source: { id: identity.id, revision: identity.revision, contentHash: identity.contentHash },
          embedding: { model: selected?.id ?? "pending", modelSha256: selected?.sha256 ?? null, chunkPolicy: CHUNK_POLICY },
          status: "indexing", error: null, extraction: null, chunks: [], updatedAt: Date.now() });
        if (capability.isRetirement(controller.signal.reason)) throw retirementReason;
        let result;
        try {
          reading = extract(capability, { input: lease, name: record.name }, controller.signal);
          result = await reading;
        } finally { reading = null; }
        if (capability.isRetirement(controller.signal.reason)) throw retirementReason;
        if (!result?.ok || !result.extraction || typeof result.extraction.text !== "string" || !result.extraction.text.trim())
          fail("MIRA_INDEX_EXTRACTION_EMPTY");
        let chunks = chunkText(result.extraction.text, record.name);
        if (chunks.length) {
          const embedded = await embedChunks(chunks, controller.signal, (debt) => capability.markCleanupDebt(debt));
          chunks = embedded.chunks; selected = embedded.identity;
          // A failed embedding lease release is cleanup debt: it prevents
          // the READY commit and the attempt reports it truthfully.
          if (debtCell.error) throw debtCell.error;
        }
        const ready = { schema: SCHEMA, source: { id: identity.id, revision: identity.revision, contentHash: identity.contentHash },
          embedding: { model: selected?.id ?? "pending", modelSha256: selected?.sha256 ?? null, chunkPolicy: CHUNK_POLICY }, status: "ready", error: null,
          extraction: { format: result.extraction.format, totalPages: result.extraction.totalPages, pagesProcessed: result.extraction.pagesProcessed,
            truncated: result.extraction.truncated, reason: result.extraction.reason, language: result.extraction.language },
          chunks, updatedAt: Date.now() };
        if (!vectorLikeAll(ready.chunks)) fail("MIRA_INDEX_VECTORS_INVALID");
        // The source lease must physically settle before the ready commit:
        // a failed release propagates debt and blocks READY; it is never
        // swallowed into a settled success.
        try { await lease.release(); leaseReleased = true; }
        catch (debt) { capability.markCleanupDebt(debt); throw debt; }
        await persist(ready, capability);
        // Post-persist currentness: a cancel/retire that lands during final
        // settlement cannot complete this attempt as success.
        if (ledger.get(capability) !== capability || controller.signal.aborted) fail("MIRA_INDEX_ATTEMPT_STALE");
      } catch (error) {
        if (!controller.signal.aborted && currentSource(identity) && derived.get(identity.id)?.source.revision === identity.revision)
          await writeDerived(identity, { schema: SCHEMA, source: { id: identity.id, revision: identity.revision, contentHash: identity.contentHash },
            embedding: { model: selected?.id ?? "pending", modelSha256: selected?.sha256 ?? null, chunkPolicy: CHUNK_POLICY },
            status: "error", error: error?.code ?? "MIRA_INDEX_ATTEMPT_FAILED", extraction: null, chunks: [], updatedAt: Date.now() }).catch((debt) => capability.markCleanupDebt(debt));
        throw error;
      } finally {
        // The slot/ledger is retained while the physical lease release is
        // outstanding; the actual tracked descendants are drained before the
        // slot clears, without self-awaiting the outer runAttempt.
        if (!leaseReleased && lease) {
          try { await lease.release(); leaseReleased = true; }
          catch (debt) { capability.markCleanupDebt(debt); }
        }
        await Promise.allSettled([...works]);
        // Do not clear the attempt ledger/active ownership as clean while
        // the staged descriptor's physical settlement is unproved: the
        // owner remains truthfully blocked on that unresolved capability,
        // and same-identity successors stay fenced by the retained active
        // ownership (67F-01).
        if ((!lease || leaseReleased) && !stagedCell.unproved) {
          ledger.delete(capability);
          if (active?.capability === capability) active = null;
        }
        // A lease whose release failed is still physically outstanding: the
        // slot stays retained and quiescence reports the retained debt.
      }
    })());
    return work;
  }
  async function pump() {
    if (pumping || retiring || !activated) return;
    pumping = true;
    try {
      for (;;) {
        if (retiring) break;
        const identity = queued.shift();
        if (!identity) break;
        if (!currentSource(identity)) { queuedKeys.delete(keyOf(identity)); continue; }
        const record = currentSource(identity);
        // 3FB-01: the pump applies the same rule — the retained
        // unproved-staged active owner keeps its controller/currentness;
        // the successor is fenced by the runAttempt guard instead.
        if (active?.identity.id === identity.id && !active.capability.stagedSettlementUnproved())
          active.controller.abort(Object.assign(new Error("MIRA_INDEX_ATTEMPT_CANCELLED"), {code:"MIRA_INDEX_ATTEMPT_CANCELLED"}));
        try {
          await runAttempt(identity, record).then(() => recovery.done(identity), error => recovery.failed(identity,error));
        }
        finally { if (!queued.some((item) => keyOf(item) === keyOf(identity))) queuedKeys.delete(keyOf(identity)); }
      }
    } finally { pumping = false; }
  }
  const api = Object.freeze({
    async initialize() {
      if (retiring) fail("MIRA_INDEX_RETIRED");
      if (initialized) return;
      await mkdir(root, { recursive: true, mode: 0o700 });
      for (const name of await readdir(root)) {
        if (!/^[0-9a-f-]{36}\.json$/.test(name)) continue;
        const path = join(root, name);
        // lstat: the selected path itself must be a regular non-symlink
        // file; a symlink into a valid record outside the indexes namespace
        // is disposable derived state, never adopted.
        const info = await lstat(path);
        if (!info.isFile() || info.isSymbolicLink()) { await rm(path, { force: true }); continue; }
        let record;
        try { record = JSON.parse(await readFile(path, "utf8")); } catch { await rm(path, { force: true }); continue; }
        if (!validRecord(record) || record.source.id !== name.slice(0, -5)) { await rm(path, { force: true }); continue; }
        if (!catalog.snapshot().sources.some((row) => row.id === record.source.id)) { await rm(path, { force: true }); continue; }
        derived.set(record.source.id, record);
      }
      initialized = true;
    },
    enqueue(record) {
      live(); if (!plain(record) || !validIdentity(record)) fail("MIRA_INDEX_ENQUEUE_INVALID");
      const identity = { id: record.id, revision: record.revision, contentHash: record.contentHash };
      const key = keyOf(identity);
      if (queuedKeys.has(key)) return;
      const offered = offers.get(identity.contentHash);
      if (offered && !(active && active.identity.id === record.id)) {
        // The same content indexed with this computer's embedding model: the record stands in for the work.
        const write = track((async () => {
          await mkdir(root, { recursive: true, mode: 0o700 });
          await writeDerived(identity, { ...offered.record, source: { ...identity }, updatedAt: Date.now() });
          return true;
        })()).catch(() => false);
        offered.writes?.set(identity.id, write);
        return;
      }
      for (let index = queued.length - 1; index >= 0; index -= 1) if (queued[index].id === record.id) { queuedKeys.delete(keyOf(queued.splice(index, 1)[0])); }
      // 3FB-01: while the retained active owner's staged close settlement
      // is unproved, a same-source enqueue must not abort/invalidate that
      // capability — the successor is rejected by the runAttempt guard
      // without mutating the retained owner's controller/currentness.
      if (active && active.identity.id === record.id && !active.capability.stagedSettlementUnproved())
        active.controller.abort(Object.assign(new Error("MIRA_INDEX_ATTEMPT_CANCELLED"), {code:"MIRA_INDEX_ATTEMPT_CANCELLED"}));
      queued.push(identity); queuedKeys.add(key);
      const status = track((async () => {
        if (!derived.has(identity.id)) await mkdir(root, { recursive: true, mode: 0o700 });
        await writeDerived(identity, { schema: SCHEMA, source: { ...identity },
          embedding: { model: selected?.id ?? "pending", modelSha256: selected?.sha256 ?? null, chunkPolicy: CHUNK_POLICY },
          status: "queued", error: null, extraction: null, chunks: [], updatedAt: Date.now() });
      })());
      // The pump for this identity starts only after its own queued status
      // write has settled: a fast attempt can no longer land a terminal
      // status that the earlier queued write then overwrites.
      void status.finally(() => pump()).catch(() => {});
    },
    // O28: a backup's ready index for content a restore is about to publish,
    // taken by enqueue when its embedding model is this computer's; otherwise
    // false, and the restored source is indexed as any new source is.
    async offerReady(record, writes) {
      live();
      if (!plain(record) || !validRecord(record) || record.status !== "ready") return false;
      let model = selected;
      if (!model) {
        try {
          const use = await acquireEmbedding({ signal: new AbortController().signal });
          model = { id: use.modelArtifact.id, sha256: use.modelArtifact.sha256 };
          selected = model;
          await use.release();
        } catch { return false; }
      }
      if (record.embedding.model !== model.id || record.embedding.modelSha256 !== model.sha256) return false;
      offers.set(record.source.contentHash, { record, writes });
      return true;
    },
    withdrawOffers(hashes) { for (const hash of hashes) offers.delete(hash); },
    // Cancellation carries the exact current {id, revision, contentHash}
    // truth for each affected source: an attempt is cancelled only when its
    // admitted identity differs from that current identity, so a newer
    // revision can never be cancelled by source ID alone.
    cancel(values) {
      live(); if (!Array.isArray(values) || !values.length) fail("MIRA_INDEX_CANCEL_INVALID");
      const current = new Map();
      for (const value of values) {
        if (!validIdentity(value)) fail("MIRA_INDEX_CANCEL_INVALID");
        current.set(value.id, value);
      }
      const differs = (identity) => {
        const expected = current.get(identity.id);
        return expected !== undefined && (identity.revision !== expected.revision || identity.contentHash !== expected.contentHash);
      };
      for (let index = queued.length - 1; index >= 0; index -= 1) {
        const entry = queued[index];
        if (differs(entry)) queuedKeys.delete(keyOf(queued.splice(index, 1)[0]));
      }
      if (active && differs(active.identity)) active.controller.abort(Object.assign(new Error("MIRA_INDEX_ATTEMPT_CANCELLED"), {code:"MIRA_INDEX_ATTEMPT_CANCELLED"}));
    },
    captureReady(identities) {
      live(); if (!Array.isArray(identities) || identities.some((identity) => !validIdentity(identity))) fail("MIRA_INDEX_CAPTURE_INVALID");
      const records = [];
      for (const identity of identities) {
        const record = derived.get(identity.id);
        if (!record || record.status !== "ready" || record.source.id !== identity.id || record.source.revision !== identity.revision ||
            record.source.contentHash !== identity.contentHash || record.embedding.chunkPolicy !== CHUNK_POLICY ||
            (selected !== null && (record.embedding.model !== selected.id || record.embedding.modelSha256 !== selected.sha256))) continue;
        records.push(Object.freeze({ ...record, source: Object.freeze({ ...record.source }), embedding: Object.freeze({ ...record.embedding }),
          extraction: Object.freeze({ ...record.extraction }), chunks: Object.freeze(record.chunks.map((chunk) => Object.freeze({ ...chunk }))) }));
      }
      return Object.freeze({ records, assertCurrent() {
        for (const identity of identities) if (!currentSource(identity)) fail("MIRA_INDEX_CAPTURE_STALE");
      } });
    },
    resolveWork(ref) {
      live(); const capability = ledger.get(ref);
      if (!capability) fail("MIRA_INDEX_WORK_STALE");
      capability.assertCurrent();
      return capability;
    },
    // DP24: restart treats a ready derived record as valid only when it binds
    // the currently selected embedding identity.  A ready record from another
    // embedding artifact is disposable derived state — rebuilt, never scored.
    // The identity is learned with one short-lived embedding use, and no
    // embedding child is acquired while every source is already known.
    async activate() {
      live(); if (!initialized) fail("MIRA_INDEX_UNINITIALIZED");
      if (activated) fail("MIRA_INDEX_ACTIVATION_INVALID");
      activated = true;
      const current = catalog.snapshot().sources;
      const toQueue = [], readyMatch = [];
      for (const row of current) {
        const record = derived.get(row.id);
        if (!record) { toQueue.push(row); continue; }
        if (record.status === "error") {
          // Contention is transient. Other settled errors remain only for the current
          // source identity: a new revision makes the stale error
          // disposable and the current revision must be indexed.
          if (!contention(record.error) && record.source.revision === row.revision && record.source.contentHash === row.contentHash) continue;
          toQueue.push(row);
          continue;
        }
        if (record.status === "ready" && record.source.id === row.id && record.source.revision === row.revision && record.source.contentHash === row.contentHash) {
          readyMatch.push({ row, record });
          continue;
        }
        toQueue.push(row);
      }
      if (readyMatch.length) {
        let identity = selected;
        if (!identity) {
          try {
            const use = await acquireEmbedding({ signal: new AbortController().signal });
            identity = { id: use.modelArtifact.id, sha256: use.modelArtifact.sha256 };
            selected = identity;
            await use.release();
          } catch { identity = null; }
        }
        if (!retiring) for (const { row, record } of readyMatch)
          if (!identity || record.embedding.model !== identity.id || record.embedding.modelSha256 !== identity.sha256) toQueue.push(row);
      }
      if (!retiring) for (const row of toQueue) this.enqueue({ id: row.id, revision: row.revision, contentHash: row.contentHash });
      void pump().catch(() => {});
    },
    // The selected public indexing truth for the frozen source DTO: the
    // derived record's real state, never internal revision/hash data.
    indexStatuses(identities) {
      live(); if (!Array.isArray(identities) || identities.some((identity) => !validIdentity(identity))) fail("MIRA_INDEX_STATUS_INVALID");
      return Object.freeze(identities.map((identity) => {
        const record = derived.get(identity.id);
        if (!record || record.source.id !== identity.id || record.source.revision !== identity.revision || record.source.contentHash !== identity.contentHash)
          return Object.freeze({ state: "queued", error: null, chunks: 0 });
        if (record.status === "error") return Object.freeze({ state: "error", error: record.error, chunks: 0 });
        if (record.status === "ready") return Object.freeze({ state: "ready", error: null, chunks: record.chunks.length });
        return Object.freeze({ state: record.status, error: null, chunks: 0 });
      }));
    },
    beginRetire() {
      retiring = true;
      recovery.stop();
      if (active) active.controller.abort(retirementReason ??= new Error("MIRA_INDEX_RETIRED"));
      // Only the native reader must finish before its parent can stop.
      // quiesce still owns all failures, source releases and retained debt.
      if (reading) return Promise.allSettled([reading]);
    },
    async quiesce() {
      // Join the currently owned work first: the physical join is the truth,
      // and a settled rejection is not a substitute for it.  A settled
      // semantic failure (durable error recorded, slot cleared, no debt) does
      // not fail the owner — only retained physical cleanup debt does.
      const results = await Promise.allSettled([...pending]);
      const rejected = results.find(result => result.status === "rejected" &&
        !(retirementReason && result.reason === retirementReason));
      if (rejected) throw rejected.reason;
      const debt = debts.values().next().value;
      if (debt) throw debt;
    },
  });
  return api;
}
