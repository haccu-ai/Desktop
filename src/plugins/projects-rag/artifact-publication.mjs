import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rmdir } from "node:fs/promises";
import { join } from "node:path";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const freeze = (value) => Object.freeze(structuredClone(value));
const safe = (value) => typeof value === "string" && value && !value.includes("\0") && !value.startsWith("/") && !value.split("/").includes("..");
const mediaType = (value) => typeof value === "string" && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(?:;[a-z0-9!#$&^_.+\-=/]+)*$/i.test(value);
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const artifactRef = (record) => freeze({ id: record.id, mediaType: record.mediaType, fileName: record.fileName, bytes: record.bytes, sha256: record.sha256, downloadUrl: `/_runtime/artifacts/${record.id}/download` });

// This helper owns only staging directory descriptors and verified transition
// to ready/failed records.  The injected index owner remains the one writer.
export function createArtifactPublication({ root, now, resolveOperation, readRecord, mutateIndex, mutateIndexAdmitted = null, mutateIndexCleanup } = {}) {
  if (typeof root !== "string" || !root || typeof now !== "function" || typeof resolveOperation !== "function" || typeof readRecord !== "function" || typeof mutateIndex !== "function" ||
      (mutateIndexAdmitted !== null && typeof mutateIndexAdmitted !== "function") ||
      (mutateIndexCleanup !== undefined && typeof mutateIndexCleanup !== "function")) fail("MIRA_ARTIFACT_INVALID");
  const stages = new Map(), pending = new Set();
  let closeDebt;
  const own = (promise) => { pending.add(promise); promise.finally(() => pending.delete(promise)).catch(() => {}); return promise; };
  const operation = async (owner, operationId, cleanup = false) => {
    if (!["projects-rag", "mirabile"].includes(owner) || !UUID.test(operationId)) fail("MIRA_ARTIFACT_OPERATION_INVALID");
    const value = await resolveOperation(owner, operationId, { cleanup });
    if (!value || value.owner !== owner || value.operationId !== operationId || typeof value.assertCurrent !== "function" || typeof value.assertWritersSettled !== "function" || !Array.isArray(value.references) || !Number.isSafeInteger(value.maxOutputBytes)) fail("MIRA_ARTIFACT_OPERATION_INVALID");
    if (!cleanup) value.assertCurrent(); return value;
  };
  // A stage close failure is retained as cleanup debt; the ledger entry is
  // removed only after the actual close succeeded.
  const closeStage = async (id) => {
    const stage = stages.get(id);
    if (!stage) return;
    try { await stage.directory.close(); }
    catch (error) { closeDebt ??= error; throw error; }
    stages.delete(id);
  };
  const checkExpected = (expected) => exact(expected, ["revision", "operationId", "bytes", "sha256", "mediaType"]) && expected.revision === 1 && UUID.test(expected.operationId) && Number.isSafeInteger(expected.bytes) && expected.bytes >= 0 && HASH.test(expected.sha256) && typeof expected.mediaType === "string" && expected.mediaType.length > 0;
  return Object.freeze({
    stage(spec) { return own((async () => {
      if (!exact(spec, ["owner", "mediaType", "fileName", "retention", "sourceRevision", "operationId"]) || !["projects-rag", "mirabile"].includes(spec.owner) || !mediaType(spec.mediaType) || !safe(spec.fileName) || !["conversation", "project", "temporary"].includes(spec.retention) || !(spec.sourceRevision === null || Number.isSafeInteger(spec.sourceRevision)) || !UUID.test(spec.operationId)) fail("MIRA_ARTIFACT_INVALID");
      const owner = await operation(spec.owner, spec.operationId); if (owner.sourceRevision !== spec.sourceRevision) fail("MIRA_ARTIFACT_STALE");
      // The admitted retention class must be the one the authenticated
      // operation's reference class derives: conversation references derive
      // conversation, other live references derive project, no references
      // derive temporary.  Any other admission is an internally inconsistent
      // lifetime class and never becomes a durable record.
      const expectedRetention = owner.references.some((reference) => reference.kind === "conversation") ? "conversation" : owner.references.length ? "project" : "temporary";
      if (spec.retention !== expectedRetention) fail("MIRA_ARTIFACT_STALE");
      const id = randomUUID(), relative = `objects/${id}/content`, directoryPath = join(root, "objects", id);
      let created = false, directory, identity;
      try {
        await mkdir(directoryPath, { recursive: false, mode: 0o700 }); created = true;
        directory = await open(directoryPath, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
        // Capture the actual device/inode identity of this admitted directory
        // at acquisition; publication rechecks the canonical path against it.
        const facts = await directory.stat();
        identity = Object.freeze({ dev: facts.dev, ino: facts.ino, directoryPath });
        const record = { id, revision: 1, owner: spec.owner, mediaType: spec.mediaType, fileName: spec.fileName, bytes: null, sha256: null, status: "staging", retention: spec.retention, sourceRevision: spec.sourceRevision, operationId: spec.operationId, contentRef: relative, references: [], createdAt: now(), expiresAt: null, deletionRequestedAt: null };
        // The stage call's own live fence reserved this admission at the
        // public call site; commit under the admitted fence so a retirement
        // begun while this operation resolved cannot abandon it.
        await (mutateIndexAdmitted ?? mutateIndex)(async ({ records }) => ({ records: [...records, record], result: undefined }));
        stages.set(id, { directory, directoryPath, relative, owner: spec.owner, operationId: spec.operationId, identity }); directory = undefined;
        return freeze({ id, revision: 1, operationId: spec.operationId, outputPath: `/proc/self/fd/${stages.get(id).directory.fd}/content` });
      } catch (error) {
        // An index-mutation failure whose tmp→index rename already succeeded
        // leaves a committed index that may now reference this stage: retain
        // the directory and its open descriptor in the stage map so failMany
        // and quiesce discover and settle it, instead of deleting a possibly
        // committed artifact (post-rename uncertainty).
        if (error?.atomicFileEffects?.renamed === true && directory) {
          stages.set(id, { directory, directoryPath, relative, owner: spec.owner, operationId: spec.operationId, identity });
          throw error;
        }
        // Partial mkdir/open/index-commit failures are accounted for before
        // the next operation: close a held descriptor (a failed close is
        // retained as debt) and remove only the directory this call created.
        // An unexpected existing directory is neither adopted nor removed.
        if (directory) { try { await directory.close(); } catch (closeError) { closeDebt ??= closeError; } }
        // The index mutation did not commit, so no durable record can ever
        // discover this owner-created directory: a failed removal is retained
        // as cleanup debt (quiescence reports it), never swallowed.
        if (created) { try { await rmdir(directoryPath); } catch (error) { closeDebt ??= error; } }
        throw error;
      }
    })()); },
    publish(id, expected) { return this.publishMany([{ id, expected }]).then((items) => items[0]); },
    publishMany(items) { return own(mutateIndex(async ({ records }) => {
      if (!Array.isArray(items) || !items.length || items.length > 2000 || new Set(items.map((item) => item?.id)).size !== items.length || items.some((item) => !UUID.test(item?.id) || !checkExpected(item.expected))) fail("MIRA_ARTIFACT_INVALID");
      const staged = items.map((item) => ({ item, record: records.find((record) => record.id === item.id), stage: stages.get(item.id) }));
      if (staged.some(({ record, stage }) => !record || !stage || record.status !== "staging" || record.revision !== 1 || record.operationId !== stage.operationId || record.owner !== stage.owner)) fail("MIRA_ARTIFACT_STALE");
      const owner = await operation(staged[0].record.owner, staged[0].record.operationId);
      if (staged.some(({ record, item }) => record.owner !== owner.owner || record.operationId !== owner.operationId || item.expected.operationId !== owner.operationId || record.sourceRevision !== owner.sourceRevision)) fail("MIRA_ARTIFACT_STALE");
      // Every async writer of the operation must be physically settled before
      // content is verified or the ready commit is attempted.
      await owner.assertWritersSettled();
      owner.assertCurrent();
      let total = 0; const ready = new Map();
      for (const { item, record, stage } of staged) {
        owner.assertCurrent();
        // The canonical stage path must still denote the captured directory:
        // a moved/replaced/symlinked path cannot become a ready manifest for
        // different bytes.
        let directoryFacts;
        try { directoryFacts = await lstat(stage.directoryPath); }
        catch { fail("MIRA_ARTIFACT_OUTPUT_INVALID"); }
        if (!directoryFacts.isDirectory() || directoryFacts.dev !== stage.identity.dev || directoryFacts.ino !== stage.identity.ino) fail("MIRA_ARTIFACT_OUTPUT_INVALID");
        // The aggregate output limit is enforced before the read as well as
        // during it.
        if (!Number.isSafeInteger(total + item.expected.bytes) || total + item.expected.bytes > owner.maxOutputBytes) fail("MIRA_ARTIFACT_OUTPUT_TOO_LARGE");
        // Verify and read content through the retained admitted stage-directory
        // descriptor, never by trusting the old pathname.
        let handle;
        try { handle = await open(`/proc/self/fd/${stage.directory.fd}/content`, constants.O_RDONLY | constants.O_NOFOLLOW); }
        catch { fail("MIRA_ARTIFACT_OUTPUT_INVALID"); }
        let contentFacts;
        try {
          owner.assertCurrent();
          contentFacts = await handle.stat();
          owner.assertCurrent();
          if (!contentFacts.isFile() || contentFacts.size !== item.expected.bytes) fail("MIRA_ARTIFACT_OUTPUT_INVALID");
          // Feed every actual read slice into the hash immediately; the
          // reusable block buffer is never re-hashed after overwrite.
          const hash = createHash("sha256");
          let bytes = 0;
          const block = Buffer.allocUnsafe(1024 * 1024);
          for (;;) {
            const { bytesRead } = await handle.read(block, 0, block.length, bytes);
            if (bytesRead === 0) break;
            owner.assertCurrent();
            hash.update(block.subarray(0, bytesRead));
            bytes += bytesRead;
            // Positional reads account for short reads and unexpected
            // additional bytes; the aggregate limit is rechecked per slice.
            if (bytes > item.expected.bytes || total + bytes > owner.maxOutputBytes) fail("MIRA_ARTIFACT_OUTPUT_INVALID");
          }
          owner.assertCurrent();
          if (bytes !== item.expected.bytes) fail("MIRA_ARTIFACT_OUTPUT_INVALID");
          const after = await handle.stat();
          if (after.dev !== contentFacts.dev || after.ino !== contentFacts.ino) fail("MIRA_ARTIFACT_OUTPUT_INVALID");
          const digest = hash.digest("hex");
          if (digest !== item.expected.sha256 || record.mediaType !== item.expected.mediaType) fail("MIRA_ARTIFACT_OUTPUT_INVALID");
          total += bytes;
          ready.set(record.id, { ...record, revision: 2, bytes, sha256: digest, status: "ready", references: freeze(owner.references), expiresAt: record.retention === "temporary" ? now() + 86400000 : null });
        } finally {
          // The verifier close failure is retained as debt and escapes; it
          // never disappears in a catch handler.
          try { await handle.close(); }
          catch (error) { closeDebt ??= error; throw error; }
        }
      }
      // Recheck operation/current/source identity before the atomic ready commit.
      owner.assertCurrent();
      const next = records.map((record) => ready.get(record.id) ?? record); const result = staged.map(({ record }) => artifactRef(ready.get(record.id)));
      return { records: next, result };
    }).then(async (result) => { for (const item of items) await closeStage(item.id); return result; })); },
    // Authenticated cleanup: uses the cleanup admission (retirement does not
    // fence an already-admitted failMany) and resolves the owned operation
    // with cleanup:true so a retiring operation's staging records can settle.
    failMany(ids, { owner, operationId } = {}) { return own((mutateIndexCleanup ?? mutateIndex)(async ({ records }) => {
      if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length || ids.some((id) => !UUID.test(id))) fail("MIRA_ARTIFACT_INVALID");
      const value = await operation(owner, operationId, true); await value.assertWritersSettled();
      const candidates = ids.map((id) => records.find((record) => record.id === id));
      if (candidates.some((record) => !record || record.owner !== owner || record.operationId !== operationId || record.status !== "staging")) fail("MIRA_ARTIFACT_STALE");
      return { records: records.map((record) => candidates.includes(record) ? { ...record, revision: record.revision + 1, status: "failed" } : record), result: undefined };
    }).then(async (result) => { for (const id of ids) await closeStage(id); return result; })); },
    activeIds() { return new Set(stages.keys()); },
    async quiesce() {
      const results = await Promise.allSettled([...pending]);
      for (const stage of [...stages.keys()]) { try { await closeStage(stage); } catch { /* debt retained */ } }
      const failure = results.find((result) => result.status === "rejected");
      if (failure) throw failure.reason;
      if (closeDebt) throw closeDebt;
    },
  });
}
