import { readCheckedFile } from "../../lib/checked-read.mjs";
import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream, read } from "node:fs";
import { lstat, mkdir, open, unlink } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { atomicReplaceFile } from "../../lib/atomic-file.mjs";

const LIMIT = 67108864, DIGEST = /^[0-9a-f]{64}$/;
const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const freeze = (value) => Object.freeze(structuredClone(value));
const safeName = (name) => {
  if (typeof name !== "string") fail("MIRA_SOURCE_INVALID");
  const base = name.replace(/^.*[\\/]/, "").replace(/[^\p{L}\p{N}._() \-]/gu, "_").slice(0, 180);
  return !base || base === "." || base === ".." ? "source" : base;
};
async function bytesOf(body, signal) {
  if (body instanceof Uint8Array) { if (body.byteLength > LIMIT) fail("MIRA_SOURCE_TOO_LARGE"); return Buffer.from(body); }
  if (!body || typeof body[Symbol.asyncIterator] !== "function") fail("MIRA_SOURCE_INVALID");
  const chunks = []; let total = 0;
  for await (const value of body) { signal?.throwIfAborted(); if (!(value instanceof Uint8Array)) fail("MIRA_SOURCE_INVALID"); total += value.byteLength; if (total > LIMIT) fail("MIRA_SOURCE_TOO_LARGE"); chunks.push(Buffer.from(value)); }
  return Buffer.concat(chunks, total);
}
async function verified(path, hash, expectedBytes) {
  const stat = await lstat(path); if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== expectedBytes || stat.size > LIMIT) fail("MIRA_SOURCE_CONTENT_INVALID");
  const bytes = await readCheckedFile(path, stat); if (createHash("sha256").update(bytes).digest("hex") !== hash) fail("MIRA_SOURCE_CONTENT_INVALID"); return bytes;
}

// Immutable content bytes are owned here; catalogue visibility remains solely
// in the injected catalog transaction owner.
export function createSourceStore({ root, catalog, assertIncarnation = () => {}, retirementSignal, onCommitted = () => {} } = {}) {
  if (typeof root !== "string" || !root || !catalog || typeof catalog.snapshot !== "function" || typeof catalog.commitSource !== "function" || typeof catalog.removeSource !== "function" || typeof catalog.removeIf !== "function" || typeof assertIncarnation !== "function" || typeof onCommitted !== "function") fail("MIRA_SOURCE_INVALID");
  let retiring = false, initialized = false; const holds = new Map(), writes = new Map(), pending = new Set(), workControllers = new Map(), closeDebts = new Set(), reclamationDebts = new Set(), readerCloses = new Set();
  // Post-commit callbacks serialize in commit order: a paused older callback
  // can never enqueue a stale revision after its successor has been admitted.
  let commitChain = Promise.resolve();
  // Retirement-safe reference truth: at beginRetire the catalog is still
  // live in the root sequence, so the live hashes are captured now; later
  // cleanup never needs a new catalog admission.
  let retiredSourceHashes = null;
  const live = () => { if (retiring) fail("MIRA_SOURCE_RETIRED"); retirementSignal?.throwIfAborted(); assertIncarnation(); };
  const records = () => catalog.snapshot().sources;
  const current = (identity) => records().find((row) => row.id === identity.id && row.revision === identity.revision && row.contentHash === identity.contentHash);
  const contentPath = (hash) => { if (!DIGEST.test(hash)) fail("MIRA_SOURCE_INVALID"); return join(root, hash); };
  const hold = (hash) => holds.set(hash, (holds.get(hash) || 0) + 1);
  const releaseHold = (hash) => { const value = holds.get(hash) || 0; if (value <= 1) holds.delete(hash); else holds.set(hash, value - 1); };
  const writeHold = (hash) => writes.set(hash, (writes.get(hash) || 0) + 1);
  const releaseWrite = (hash) => { const value = writes.get(hash) || 0; if (value <= 1) writes.delete(hash); else writes.set(hash, value - 1); };
  const referenced = (hash) => {
    if (retiredSourceHashes) return retiredSourceHashes.has(hash);
    try { return records().some((record) => record.contentHash === hash); }
    catch (error) { if (error?.code !== "MIRA_CATALOG_RETIRED") throw error; return false; }
  };
  // Reclamation rechecks references and holds synchronously at the actual
  // unlink admission: a live lease, an in-flight publication write or a
  // catalog reference each fence the physical unlink.  Reference truth comes
  // from the retirement-safe capture, never a post-retirement catalog read.
  const unlinking = new Map();
  const reclaim = async (hash) => {
    if (holds.has(hash) || writes.has(hash) || referenced(hash)) return;
    if (unlinking.has(hash)) return unlinking.get(hash);
    const removal = unlink(contentPath(hash)).catch((error) => {
      if (error?.code === "ENOENT") return;
      reclamationDebts.add(error);
      throw error;
    }).finally(() => unlinking.delete(hash));
    unlinking.set(hash, removal);
    return removal;
  };
  async function publish({ ownerKind, ownerId, ownerCreatedAt, name, body, format, origin, typedMemory = null }, signal, requireAbsent = false, originalCreatedAt) {
    live(); if (!["projects", "libraries", "portfolios", "personas"].includes(ownerKind) || typeof ownerId !== "string" || typeof format !== "string" || !origin || ![null, "note", "decision", "assumption", "instruction"].includes(typedMemory) || (ownerKind === "personas" && typedMemory !== null)) fail("MIRA_SOURCE_INVALID");
    // One owned controller per admitted write: beginRetire aborts exactly
    // the owned work; the caller signal composes into it.
    const controller = new AbortController();
    const onAbort = () => controller.abort(signal.reason);
    if (signal?.aborted) controller.abort(signal.reason);
    else signal?.addEventListener("abort", onAbort, { once: true });
    const workSignal = controller.signal;
    const work = (async () => {
      try {
        const normalized = safeName(name);
        // Synchronous admission-time prior-state capture: this exact row is
        // what commitSource CAS-validates against, even if the async body read
        // spans another commit of the same source.
        const old = records().find((row) => row.ownerKind === ownerKind && row.ownerId === ownerId && row.name === normalized);
        if (requireAbsent && old) fail("MIRA_CATALOG_STALE");
        const bytes = await bytesOf(body, workSignal); live();
        const hash = createHash("sha256").update(bytes).digest("hex"), target = contentPath(hash);
        const at = new Date().toISOString();
        // Standing decisions and assumptions sort by creation time, not restore time.
        const original = typeof originalCreatedAt === "string" && originalCreatedAt.length === 24 &&
          originalCreatedAt <= at && Number.isFinite(Date.parse(originalCreatedAt)) &&
          new Date(originalCreatedAt).toISOString() === originalCreatedAt ? originalCreatedAt : at;
        const record = { id: old?.id ?? randomUUID(), ownerKind, ownerId, name: normalized, revision: (old?.revision ?? 0) + 1, contentHash: hash, contentRef: hash, format, bytes: bytes.byteLength, createdAt: old?.createdAt ?? original, origin: structuredClone(origin), typedMemory };
        const expected = old ? { id: old.id, revision: old.revision, contentHash: old.contentHash } : null;
        // Reserve before any filesystem lookup, even on a dedup hit. Join
        // an unlink admitted earlier; our hold fences new ones through CAS.
        writeHold(hash);
        let ready = false, admitted = false, committed = false;
        try {
          if (unlinking.has(hash)) await unlinking.get(hash);
          try { await verified(target, hash, bytes.byteLength); }
          catch (error) {
            if (error?.code !== "ENOENT") throw error;
            await atomicReplaceFile(target, bytes, { signal: workSignal });
            await verified(target, hash, bytes.byteLength);
          }
          ready = true;
          workSignal.throwIfAborted();
          admitted = true;
          await catalog.commitSource(expected, record, ownerCreatedAt);
          committed = true;
          // A queued commit may have landed after the retirement snapshot.
          retiredSourceHashes?.add(hash);
        } catch (error) {
          // Never reclaim after an uncertain durable publication.
          if (error.atomicFileEffects?.renamed || error.code === "MIRA_CATALOG_COMMIT_UNCERTAIN") ready = false;
          // Even a rejected commit can represent a post-write invalidation
          // failure. A retired catalog cannot disprove such a reference.
          if (admitted && error.code !== "MIRA_CATALOG_STALE" && error.code !== "MIRA_CATALOG_NOT_FOUND")
            retiredSourceHashes?.add(hash);
          throw error;
        } finally {
          releaseWrite(hash);
          if (ready && !committed) await reclaim(hash);
        }
        // The post-commit callback runs through the store's serialized
        // commit-order chain (after this exact catalog commit): a paused
        // older callback settles before its successor's callback is ever
        // admitted, so a stale revision can never displace the current one.
        const step = commitChain.then(() => { live(); onCommitted(freeze(record)); });
        commitChain = step.catch(() => {});
        await step;
        return freeze(record);
      } finally {
        signal?.removeEventListener("abort", onAbort);
      }
    })();
    pending.add(work); workControllers.set(work, controller);
    try { return await work; } finally { pending.delete(work); workControllers.delete(work); }
  }
  return Object.freeze({
    async initialize() { live(); await mkdir(root, { recursive: true, mode: 0o700 }); for (const record of records()) await verified(contentPath(record.contentRef), record.contentHash, record.bytes); initialized = true; },
    publishUpload(spec, signal) { if (!initialized) return Promise.reject(Object.assign(new Error("MIRA_SOURCE_UNINITIALIZED"), { code: "MIRA_SOURCE_UNINITIALIZED" })); return publish(spec, signal); },
    // Export-generated durable memory/share copies require destination
    // absence: the absence requirement is part of the same serialized
    // publication transaction (synchronous admission-time capture), never a
    // separate snapshot check followed by a replacement publication.
    publishNew(spec, signal, originalCreatedAt) { if (!initialized) return Promise.reject(Object.assign(new Error("MIRA_SOURCE_UNINITIALIZED"), { code: "MIRA_SOURCE_UNINITIALIZED" })); return publish(spec, signal, true, originalCreatedAt); },
    async copy({ source, ownerKind, ownerId, name, origin, typedMemory }, signal) { if (!source || typeof source.openRead !== "function") fail("MIRA_SOURCE_INVALID"); const reader = await source.openRead(); const record = await publish({ ownerKind, ownerId, name, body: reader, format: source.source.format, origin, typedMemory }, signal, true); return record; },
    async acquire(identity, signal) {
      live(); if (!initialized || !identity || !current(identity)) fail("MIRA_SOURCE_STALE"); const source = freeze(current(identity)); const hash = source.contentHash; hold(hash);
      // One no-follow descriptor for the whole lease: the descriptor's own
      // stat binds file/size to the recorded content, the bytes are hashed
      // through the retained descriptor, and openRead streams through the
      // same descriptor.  A later path replacement cannot swap content
      // under a held lease.
      let handle;
      try {
        handle = await open(contentPath(source.contentRef), constants.O_RDONLY | constants.O_NOFOLLOW);
        const facts = await handle.stat();
        if (!facts.isFile() || facts.size !== source.bytes || facts.size > LIMIT) fail("MIRA_SOURCE_CONTENT_INVALID");
        const bytes = Buffer.alloc(facts.size);
        let offset = 0;
        // Node's public read result is {bytesRead, buffer}; regular-file
        // reads may legally be short, so the loop must advance by
        // bytesRead and bound itself: a zero-byte read below the recorded
        // size cannot make progress and is rejected, not looped.
        while (offset < facts.size) {
          const result = await handle.read(bytes, offset, facts.size - offset, offset);
          if (!Number.isSafeInteger(result.bytesRead) || result.bytesRead <= 0) fail("MIRA_SOURCE_CONTENT_INVALID");
          offset += result.bytesRead;
        }
        if (createHash("sha256").update(bytes).digest("hex") !== hash) fail("MIRA_SOURCE_CONTENT_INVALID");
      } catch (error) {
        if (handle) { try { await handle.close(); } catch (closeError) { closeDebts.add(closeError); } }
        releaseHold(hash); throw error;
      }
      let released = false, closePromise = null; const readers = new Set();
      const assertCurrent = () => { live(); if (released || !current(source)) fail("MIRA_SOURCE_STALE"); };
      const openRead = async () => {
        assertCurrent();
        // One fresh no-follow descriptor per openRead: every tracked read
        // owns an independent physical fd and read position, so repeated or
        // concurrent reads of a still-valid lease never share a cursor and
        // the lease's release never closes a reader's descriptor early.  The
        // descriptor is re-verified against the recorded content facts.
        const reader = await open(contentPath(source.contentRef), constants.O_RDONLY | constants.O_NOFOLLOW);
        // The fresh reader descriptor belongs to the store and the lease
        // ownership ledger until its physical close settles: exactly one
        // close is started (post-open validation failure or stream cleanup);
        // the close capability itself is retained in the owner ledger until
        // settlement is proved — a non-EBADF rejection stays retained (with
        // its exact error as close debt) instead of being converted into a
        // fulfilled bookkeeping promise; and the ownership record is deleted
        // only when the physical close has settled, so stream-presentation
        // settling never erases ownership early and lease release can never
        // falsely complete as though cleanup had settled.
        let closePromise = null;
        let settledResolve;
        const settled = new Promise((resolve) => { settledResolve = resolve; });
        const startClose = () => {
          if (closePromise) return closePromise;
          closePromise = reader.close();
          readerCloses.add(closePromise);
          closePromise.then(
            () => { readerCloses.delete(closePromise); settledResolve(); },
            (error) => {
              if (error?.code === "EBADF") {
                // EBADF is the already-closed descriptor: physical
                // settlement is proved, no debt is recorded, and the
                // settlement witness resolves.
                readerCloses.delete(closePromise);
                settledResolve();
              } else {
                // Any other rejection keeps the exact close capability
                // retained in the owner ledger plus its exact error as
                // close debt: physical descriptor closure is explicitly
                // unproved, so the settlement witness must NOT resolve and
                // the ownership record (holding the exact FileHandle) must
                // not be deleted — lease release stays truthfully blocked
                // on the unresolved capability.
                closeDebts.add(error);
              }
            },
          ).catch(() => {});
          return closePromise;
        };
        const track = { reader, stream: null, settled };
        readers.add(track);
        void settled.finally(() => readers.delete(track)).catch(() => {});
        try {
          const facts = await reader.stat();
          if (!facts.isFile() || facts.size !== source.bytes) fail("MIRA_SOURCE_CONTENT_INVALID");
          // autoClose:false alone does not prevent destroy() from closing a
          // raw fd. Use Node's supported fs adapter to relinquish only the
          // stream's borrowed access after pending reads drain. The close
          // listener below remains the sole physical FileHandle close owner.
          const stream = createReadStream("", { fd: reader.fd, autoClose: false,
            fs: { read, close(_fd, done) { done(); } } });
          track.stream = stream;
          // 'close' fires after normal end, error, or release-driven
          // destroy: it starts the single tracked close; the ownership
          // record itself is deleted only when the physical close settles.
          stream.once("close", () => { void startClose(); });
          stream.once("error", () => stream.destroy());
          return stream;
        } catch (error) {
          // Start the single tracked close: the original read error stays
          // primary and is delivered without waiting on a close whose
          // settlement may remain unproved — the ownership record (with the
          // exact FileHandle) stays owner-retained and lease release is the
          // path that remains truthfully blocked on it.
          void startClose();
          throw error;
        }
      };
      return Object.freeze({ source, bytes: source.bytes, sha256: hash, openRead, assertCurrent, release() {
        // One idempotent shared close: concurrent and repeated release calls
        // all join the exact same physical close Promise; no second release
        // is performed after the physical close has started.  Each tracked
        // reader's own descriptor is drained and awaited first, then the
        // retained verification descriptor is physically closed.
        if (closePromise) return closePromise;
        released = true;
        closePromise = (async () => {
          // The ownership records are retained until their physical closes
          // settle: release joins each tracked reader's settlement truthfully
          // (a stream may be absent when post-open validation failed), then
          // physically closes the verification descriptor.
          for (const track of [...readers]) track.stream?.destroy();
          await Promise.allSettled([...readers].map((track) => track.settled));
          readers.clear();
          try { await handle.close(); }
          catch (error) {
            if (error?.code !== "EBADF") {
              // A close that failed to close the descriptor retains the
              // content hold and the cleanup debt until physical ownership
              // is truthfully settled; the content is not reclaimed and
              // quiescence cannot report clean.
              closeDebts.add(error); throw error;
            }
          }
          releaseHold(hash);
          await reclaim(hash);
        })();
        return closePromise;
      } });
    },
    // The DELETE path: the tombstone commits first, then the physical
    // reclamation runs as admitted, tracked store work; a failed unlink is
    // retained reclamation debt, and quiescence joins the work before it can
    // report clean.  The catalog tombstone never erases ownership of the
    // still-present hash-addressed blob.
    async remove({ ownerKind, ownerId, name, expected }, signal) {
      live(); const record = records().find((row) => row.ownerKind === ownerKind && row.ownerId === ownerId && row.name === name); if (!record) fail("MIRA_SOURCE_NOT_FOUND");
      const work = (async () => {
        await catalog.removeSource(ownerKind, ownerId, name, expected);
        await reclaim(record.contentHash);
      })();
      pending.add(work);
      try { return await work; } finally { pending.delete(work); }
    },
    // Bulk removal: one catalog commit for the rechecked selection, then each
    // distinct blob is reclaimed only if no remaining row or hold references it.
    async removeSelected({ ownerKind, ownerId, paths, revision, scoped }, signal) {
      live(); if (!initialized) fail("MIRA_SOURCE_UNINITIALIZED");
      const work = (async () => {
        const removed = await catalog.removeSources(ownerKind, ownerId, paths, { revision, scoped });
        for (const hash of new Set(removed.map((row) => row.contentHash))) await reclaim(hash);
        return removed.length;
      })();
      pending.add(work);
      try { return await work; } finally { pending.delete(work); }
    },
    // Owner deletion: the catalog tombstone (and its source-row removal) is
    // committed first; the physical blobs of the captured rows are reclaimed
    // as tracked store work afterwards, so owner deletion can no longer
    // strand hash-addressed blobs permanently.
    async removeOwner(ownerKind, ownerId, signal, expected) {
      live(); if (!initialized) fail("MIRA_SOURCE_UNINITIALIZED");
      if (!["projects", "libraries", "portfolios", "personas"].includes(ownerKind) || typeof ownerId !== "string" || !ownerId) fail("MIRA_SOURCE_INVALID");
      const work = (async () => {
        let removed;
        await catalog.removeIf(ownerKind, ownerId, (next, row) => {
          removed = next.sources.filter(source => source.ownerKind === ownerKind && source.ownerId === ownerId);
          if (!expected) return true;
          // Compensation must not delete changes made by another window.
          // Check every effect in the very transaction removing the project.
          const matches = (ids, values) => {
            const wanted = new Set(values);
            return ids.length === wanted.size && ids.every(id => wanted.has(id));
          };
          const linked = groups => groups.filter(group => group.projectIds.includes(ownerId)).map(group => group.id);
          if (ownerKind !== "projects" || !isDeepStrictEqual(row, expected.project) ||
              !matches(linked(next.portfolios), expected.portfolioIds) ||
              !matches(linked(next.libraries), expected.libraryIds) ||
              !matches(Object.keys(next.chats).filter(id => next.chats[id].includes(ownerId)), expected.threadIds) ||
              Object.values(next.personaChats).some(chat => Object.hasOwn(chat.selections, ownerId)) ||
              !matches(removed.map(source => `mira-source:${source.id}:${source.revision}`), expected.paths))
            fail("MIRA_CATALOG_STALE");
          return true;
        });
        if (!removed) fail("MIRA_CATALOG_NOT_FOUND");
        for (const row of removed) await reclaim(row.contentHash);
      })();
      pending.add(work);
      try { return await work; } finally { pending.delete(work); }
    },
    beginRetire() {
      retiring = true;
      // Capture the live reference hashes while the catalog is still live in
      // the root retirement sequence, so later cleanup-only reclamation
      // never performs a new catalog admission after retirement.
      try { retiredSourceHashes = new Set(records().map((record) => record.contentHash)); }
      catch { retiredSourceHashes = new Set(); }
      // New writes/leases/reads are rejected by live(); abort the exact
      // owned work so quiescence can join it.
      for (const controller of workControllers.values()) controller.abort(new Error("MIRA_SOURCE_RETIRED"));
    },
    async quiesce() {
      await Promise.allSettled([...pending]);
      // Every per-openRead reader descriptor is store-owned until its
      // physical close settles: the in-flight close promises are joined
      // before any retained debt can be reported.
      await Promise.allSettled([...readerCloses, ...unlinking.values()]);
      // Retained close debt is reported, not swallowed.
      if (closeDebts.size) throw closeDebts.values().next().value;
      // Retained reclamation debt (a physical unlink that failed) is
      // reported, not swallowed.
      if (reclamationDebts.size) throw reclamationDebts.values().next().value;
      // Quiescence must not report clean while an acquired lease still holds
      // its content descriptor physically outstanding.
      if (holds.size) throw Object.assign(new Error("MIRA_SOURCE_RETIREMENT_OUTSTANDING"), { code: "MIRA_SOURCE_RETIREMENT_OUTSTANDING" });
    },
  });
}
