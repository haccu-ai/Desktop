import { readCheckedFile } from "../../lib/checked-read.mjs";
import { constants } from "node:fs";
import { mkdir, lstat, open, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { atomicReplaceFile } from "../../lib/atomic-file.mjs";
import { createArtifactPublication } from "./artifact-publication.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const frozen = (value) => Object.freeze(structuredClone(value));
const plain = (value) => value && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const mime = (value) => typeof value === "string" && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(?:;[a-z0-9!#$&^_.+\-=/]+)*$/i.test(value);
const fileName = (value) => typeof value === "string" && value.length > 0 && !/[\\/\0\x00-\x1f\x7f]/.test(value) && value !== "." && value !== "..";
const reference = (value) => plain(value) && Object.keys(value).length === 2 && ["conversation", "project", "source"].includes(value.kind) && typeof value.id === "string" && value.id.length > 0;
// DP15 restart law: the record shape is exact and closed; byte/hash facts are
// null until ready; temporary ready/retired records carry their real expiry;
// durable records never carry one; reference entries are typed.
const record = (value) => {
  if (!plain(value) || Object.keys(value).length !== 16 || !UUID.test(value.id) || !Number.isSafeInteger(value.revision) || value.revision < 1 ||
      !["projects-rag", "mirabile"].includes(value.owner) || !mime(value.mediaType) || !fileName(value.fileName) ||
      !["staging", "ready", "failed", "retired"].includes(value.status) || !["conversation", "project", "temporary"].includes(value.retention) ||
      value.contentRef !== `objects/${value.id}/content` ||
      !Array.isArray(value.references) || !value.references.every(reference) ||
      !Number.isSafeInteger(value.createdAt) || value.createdAt <= 0 ||
      (value.sourceRevision !== null && (!Number.isSafeInteger(value.sourceRevision) || value.sourceRevision < 1)) ||
      !UUID.test(value.operationId) ||
      (value.deletionRequestedAt !== null && (!Number.isSafeInteger(value.deletionRequestedAt) || value.deletionRequestedAt <= 0))) return false;
  const readyFacts = value.status === "ready" || value.status === "retired";
  if (readyFacts) { if (!Number.isSafeInteger(value.bytes) || value.bytes < 0 || !HASH.test(value.sha256)) return false; }
  else if (value.bytes !== null || value.sha256 !== null) return false;
  if (value.retention === "temporary") {
    if (readyFacts && (!Number.isSafeInteger(value.expiresAt) || value.expiresAt <= 0)) return false;
    if (!readyFacts && value.expiresAt !== null) return false;
  } else if (value.expiresAt !== null) return false;
  return true;
};
const stateValid = (value) => plain(value) && Object.keys(value).length === 3 && value.schema === 1 && Number.isSafeInteger(value.revision) && value.revision >= 0 && Array.isArray(value.records) && value.records.every(record) && new Set(value.records.map((item) => item.id)).size === value.records.length;

export function createArtifacts({ root, now = Date.now, resolveOperation } = {}) {
  if (typeof root !== "string" || !root || typeof now !== "function" || typeof resolveOperation !== "function") fail("MIRA_ARTIFACT_INVALID");
  const indexPath = join(root, "artifacts.json"); let state, uncertain = false, retiring = false, active = false, timer, tail = Promise.resolve(), publication, closeDebt; const leases = new Map(), openCloses = new Set();
  const live = () => { if (retiring) fail("MIRA_ARTIFACT_RETIRED"); if (uncertain) fail("MIRA_ARTIFACT_COMMIT_UNCERTAIN"); if (!state) fail("MIRA_ARTIFACT_UNINITIALIZED"); };
  const enqueue = (work) => { const result = tail.then(work, work); tail = result.catch(() => {}); return result; };
  // In-flight sweep runs are owner work: their physical unlink/rmdir tail is
  // joined by disposal and a background (interval) sweep failure is retained
  // as debt instead of being suppressed.
  const sweepRuns = new Set(); let sweepDebt;
  // Admission is reserved synchronously at the call site (the default is the
  // full ordinary live fence); the queued callback then runs to completion —
  // retirement only fences calls made after it begins, never an already
  // admitted queue entry.
  const mutateIndex = (work, admit = live) => { admit(); return enqueue(async () => {
    if (!state) fail("MIRA_ARTIFACT_UNINITIALIZED");
    if (uncertain) fail("MIRA_ARTIFACT_COMMIT_UNCERTAIN");
    const result = await work(frozen(state));
    if (!result || !Object.hasOwn(result, "records") || !Object.hasOwn(result, "result")) fail("MIRA_ARTIFACT_INVALID");
    if (result.records === null) return result.result;
    const next = { schema: 1, revision: state.revision + 1, records: result.records };
    if (!stateValid(next)) fail("MIRA_ARTIFACT_INVALID");
    try { await atomicReplaceFile(indexPath, `${JSON.stringify(next)}\n`); } catch (error) { if (error.atomicFileEffects?.renamed) uncertain = true; throw error; }
    state = frozen(next); return result.result;
  }); };
  const readRecord = (id) => state?.records.find((item) => item.id === id) ? frozen(state.records.find((item) => item.id === id)) : null;
  const content = (value) => join(root, value.contentRef);
  return Object.freeze({
    async initialize() {
      if (state) return; await mkdir(join(root, "objects"), { recursive: true, mode: 0o700 });
      try { const info = await lstat(indexPath); if (!info.isFile() || info.isSymbolicLink()) fail("MIRA_ARTIFACT_INVALID"); const parsed = JSON.parse(await readCheckedFile(indexPath, info, "utf8")); if (!stateValid(parsed)) fail("MIRA_ARTIFACT_INVALID");
        // A ready record whose physical content is missing or not a regular
        // non-symlink file is malformed durable truth: reject activation,
        // never adopt it.  No directory scan imports arbitrary files.
        for (const value of parsed.records) {
          if (value.status !== "ready") continue;
          const contentInfo = await lstat(join(root, value.contentRef)).catch((error) => { if (error?.code !== "ENOENT") throw error; return null; });
          if (!contentInfo || !contentInfo.isFile() || contentInfo.isSymbolicLink()) fail("MIRA_ARTIFACT_INVALID");
        }
        state = frozen(parsed); }
      catch (error) { if (error?.code !== "ENOENT") { if (error.message === "MIRA_ARTIFACT_INVALID") throw error; fail("MIRA_ARTIFACT_INVALID"); } state = frozen({ schema: 1, revision: 0, records: [] }); await atomicReplaceFile(indexPath, `${JSON.stringify(state)}\n`); }
      // DP15 prior-incarnation staging recovery: a restart cannot keep a live
      // stage descriptor or operation association, so durable staging records
      // from an earlier launch are settled as failed here — the prior
      // incarnation's settlement is established by this activation — and the
      // sweep then reclaims their exact owned paths.
      if (state.records.some((record) => record.status === "staging")) {
        state = frozen({ schema: 1, revision: state.revision + 1, records: state.records.map((record) => record.status === "staging" ? { ...record, revision: record.revision + 1, status: "failed" } : record) });
        await atomicReplaceFile(indexPath, `${JSON.stringify(state)}\n`);
      }
      // Authenticated failMany cleanup admission: the ordinary retiring
      // fence stays closed, but uncertain/uninitialized index truth still
      // guards the mutation.
      const mutateIndexCleanup = (work) => mutateIndex(work, () => { if (uncertain) fail("MIRA_ARTIFACT_COMMIT_UNCERTAIN"); if (!state) fail("MIRA_ARTIFACT_UNINITIALIZED"); });
      // A stage's index commit is admitted at the public call site (stage's
      // own live fence); once admitted, retirement must not re-fence the
      // queue entry — only index truth gates the commit.
      const mutateIndexAdmitted = (work) => mutateIndex(work, () => { if (uncertain) fail("MIRA_ARTIFACT_COMMIT_UNCERTAIN"); if (!state) fail("MIRA_ARTIFACT_UNINITIALIZED"); });
      publication = createArtifactPublication({ root, now, resolveOperation, readRecord, mutateIndex, mutateIndexAdmitted, mutateIndexCleanup });
    },
    stage(spec) { live(); return publication.stage(spec); },
    publish(id, expected) { live(); return publication.publish(id, expected); },
    publishMany(items) { live(); return publication.publishMany(items); },
    // Authenticated cleanup stays admissible after beginRetire: the retiring
    // admission fence does not apply, only index truth does.
    failMany(ids, owner) { if (uncertain) fail("MIRA_ARTIFACT_COMMIT_UNCERTAIN"); if (!state) fail("MIRA_ARTIFACT_UNINITIALIZED"); return publication.failMany(ids, owner); },
    async acquire(id, action) {
      live(); if (!UUID.test(id) || !["download", "view", "mail", "save", "reference"].includes(action)) fail("MIRA_ARTIFACT_NOT_FOUND"); const value = readRecord(id);
      // Ready, unexpired, and — for durable records — backed by at least one
      // live reference; absence is a 404-equivalent, never a path leak.
      if (!value || value.status !== "ready" || value.retention === "temporary" && value.expiresAt <= now() ||
          value.retention !== "temporary" && !value.references.length) fail("MIRA_ARTIFACT_NOT_FOUND");
      // The lease count is taken before the descriptor opens; a failed open
      // decrements it again, so sweep admission never sees a phantom hold.
      leases.set(id, (leases.get(id) || 0) + 1);
      // Open one no-follow regular descriptor and bind its fstat identity to
      // the recorded verified content.  A later path replacement does not
      // grant a new file through the already-held lease.
      let handle;
      try {
        handle = await open(content(value), constants.O_RDONLY | constants.O_NOFOLLOW);
        const facts = await handle.stat();
        if (!facts.isFile() || facts.size !== value.bytes) fail("MIRA_ARTIFACT_NOT_FOUND");
      } catch (error) {
        const count = leases.get(id) || 0;
        if (count <= 1) leases.delete(id); else leases.set(id, count - 1);
        if (handle) { try { await handle.close(); } catch (closeError) { closeDebt ??= closeError; } }
        throw error;
      }
      // The exact physical close Promise is cached on the first release call
      // and returned to every concurrent/repeated caller; the lease is
      // decremented only after a confirmed close.
      let closePromise = null;
      const release = () => {
        if (closePromise) return closePromise;
        closePromise = handle.close().then(
          () => { const count = leases.get(id) || 0; if (count <= 1) leases.delete(id); else leases.set(id, count - 1); },
          (error) => {
            if (error?.code === "EBADF") {
              // EBADF: the descriptor was already physically closed (a
              // consumer that shared the fd destroyed its stream).  The
              // lease is genuinely settled: decrement, no debt.
              const count = leases.get(id) || 0;
              if (count <= 1) leases.delete(id); else leases.set(id, count - 1);
              return;
            }
            // A close that failed to close the descriptor is retained as
            // cleanup debt and the lease count is not decremented.
            closeDebt ??= error;
            throw error;
          });
        openCloses.add(closePromise); closePromise.finally(() => openCloses.delete(closePromise)).catch(() => {});
        return closePromise;
      };
      return Object.freeze({ handle, bytes: value.bytes, sha256: value.sha256, mediaType: value.mediaType, fileName: value.fileName, release });
    },
    attach(id, reference) { return mutateIndex(async ({ records }) => { const value = records.find((item) => item.id === id); if (!value || value.status !== "ready" || !plain(reference) || !["conversation", "project", "source"].includes(reference.kind) || typeof reference.id !== "string") fail("MIRA_ARTIFACT_INVALID"); if (value.references.some((item) => item.kind === reference.kind && item.id === reference.id)) return { records: null, result: frozen(value) }; return { records: records.map((item) => item.id === id ? { ...item, revision: item.revision + 1, references: [...item.references, frozen(reference)], deletionRequestedAt: null } : item), result: undefined }; }); },
    detach(id, reference) { return mutateIndex(async ({ records }) => { const value = records.find((item) => item.id === id); if (!value || !plain(reference)) fail("MIRA_ARTIFACT_INVALID"); const references = value.references.filter((item) => item.kind !== reference.kind || item.id !== reference.id); return { records: records.map((item) => item.id === id ? { ...item, revision: item.revision + 1, references, deletionRequestedAt: item.retention !== "temporary" && !references.length ? now() : item.deletionRequestedAt } : item), result: undefined }; }); },
    extendHandoff(id) { return mutateIndex(async ({ records }) => { const value = records.find((item) => item.id === id); if (!value || value.retention !== "temporary" || value.status !== "ready") fail("MIRA_ARTIFACT_INVALID"); return { records: records.map((item) => item.id === id ? { ...item, revision: item.revision + 1, expiresAt: Math.max(item.expiresAt, now() + 86400000) } : item), result: undefined }; }); },
    async sweep() {
      live();
      const run = (async () => {
        const eligible = await mutateIndex(async ({ records }) => {
          const selected = records.filter((item) => !leases.has(item.id) && !publication.activeIds().has(item.id) &&
            (item.status === "failed" || item.status === "retired" || item.status === "ready" && (item.retention === "temporary" && item.expiresAt <= now() || item.retention !== "temporary" && !item.references.length && item.deletionRequestedAt !== null)));
          // Terminal status follows the record's real facts: a record that
          // reached ready carries them into retirement; a pre-ready failed
          // record (for example a prior-incarnation staging settled at
          // restart) settles as failed — it never had facts to retire.
          return { records: records.map((item) => selected.includes(item) ? { ...item, revision: item.revision + 1, status: (item.bytes !== null && item.sha256 !== null) ? "retired" : "failed" } : item), result: selected.map((item) => frozen(item)) };
        });
        // The physical removal tail is owner work: a later pass must still
        // finish a partial deletion, and disposal joins it.
        for (const item of eligible) {
          const file = content(item), directory = join(root, "objects", item.id);
          try {
            try {
              // Recheck the exact owned path at removal: unlink only a
              // regular non-symlink file matching the recorded bytes.
              const info = await lstat(file);
              if (!info.isFile() || info.isSymbolicLink() || (item.bytes !== null && info.size !== item.bytes)) throw Object.assign(new Error("MIRA_ARTIFACT_SWEEP_STALE"), { code: "MIRA_ARTIFACT_SWEEP_STALE" });
              await unlink(file);
            } catch (error) {
              if (error?.code !== "ENOENT") throw error;
              // A partial prior pass already removed the exact owned content:
              // the content is settled and the owner-created directory removal
              // still has to run on this later pass.
            }
            // Never recursive: only the owner-created directory itself.
            const dirInfo = await lstat(directory);
            if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink()) throw Object.assign(new Error("MIRA_ARTIFACT_SWEEP_STALE"), { code: "MIRA_ARTIFACT_SWEEP_STALE" });
            await rmdir(directory);
          } catch (error) {
            // The owner-created directory is already gone too: the item is
            // fully swept and no retry target remains.
            if (error?.code !== "ENOENT") throw error;
          }
        }
      })();
      sweepRuns.add(run); run.finally(() => sweepRuns.delete(run)).catch(() => {});
      return run;
    },
    activate() {
      live(); if (active) fail("MIRA_ARTIFACT_ACTIVATION_INVALID"); active = true;
      // An interval sweep failure is retained as cleanup debt: retired but
      // physically unsettled records are not a clean owner.
      timer = setInterval(() => this.sweep().catch((error) => { sweepDebt ??= error; }), 60000);
      timer.unref?.();
    },
    beginRetire() { retiring = true; if (timer) clearInterval(timer); },
    async dispose() {
      this.beginRetire();
      await tail;
      // Join the actual acquired readers whose physical close is in flight;
      // a held reader prevents a clean disposal result.  Disposal never
      // closes a borrowed handle itself and never waits on its own outer
      // Promise.
      await Promise.allSettled([...openCloses]);
      // Join any in-flight sweep physical tail; an interval sweep that failed
      // is reported as retained cleanup debt.
      await Promise.allSettled([...sweepRuns]);
      if (sweepDebt) throw sweepDebt;
      if (publication) await publication.quiesce();
      // Known debt reports failure without fabricating physical settlement.
      if (closeDebt) throw closeDebt;
      // Disposal must not report clean while an acquired lease whose release
      // was never started still holds its descriptor physically open.
      if (leases.size) throw Object.assign(new Error("MIRA_ARTIFACT_RETIREMENT_OUTSTANDING"), { code: "MIRA_ARTIFACT_RETIREMENT_OUTSTANDING" });
    },
  });
}
