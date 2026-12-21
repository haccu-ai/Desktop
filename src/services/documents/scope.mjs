import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { createPermitLedger, manifestDigest } from "../../plugins/projects-rag/documents/operation-permit.mjs";
import { createReplayClaims } from "../../plugins/projects-rag/documents/replay-claims.mjs";
import { validateInputManifest } from "../../plugins/projects-rag/documents/input-manifest.mjs";

const ID = /^[0-9a-f]{32}$/;
const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const tool = (value) => typeof value === "string" && /^documents_[a-z][a-z0-9_]{0,95}$/.test(value);

async function directory(path) {
  try { return await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); }
  catch (error) {
    if (error.code === "ENOTDIR" || error.code === "ELOOP") fail("DOCUMENT_SCOPE_ROOT_INVALID");
    throw error;
  }
}
async function file(parent, name) {
  const handle = await open(`/proc/self/fd/${parent.fd}/${name}`, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { const stat = await handle.stat(); if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 32 * 1024 * 1024) fail("DOCUMENT_INPUT_MANIFEST_INVALID"); return await handle.readFile("utf8"); }
  finally { await handle.close(); }
}

// Service-side capability verifier.  It never discovers an operation from a
// model path: the signed permit selects one opaque operation root.
//
// The service is the sole replay-admission seam: after every complete
// non-mutating binding check, one replay-claims admission (active slot +
// durable tombstone) gates dispatch, and the admitted record's stored
// settlement releases the active slot only after the actual descriptor
// cleanup settled.  A borrowed rootHandle (production) is never closed here;
// an owned root (opened by this service) is closed on disposal.
export async function createDocumentScopeService({ root, launcherEpoch, secret, clock = process.hrtime.bigint, rootHandle = null, replay = null } = {}) {
  if (typeof root !== "string" || !root || !ID.test(launcherEpoch) || !Buffer.isBuffer(secret) || secret.length !== 32 || typeof clock !== "function") fail("DOCUMENT_SCOPE_ROOT_INVALID");
  if (rootHandle !== null && (!rootHandle || !Number.isSafeInteger(rootHandle.fd))) fail("DOCUMENT_SCOPE_ROOT_INVALID");
  if (replay !== null && (typeof replay?.claim !== "function" || typeof replay?.fence !== "function" || typeof replay?.retire !== "function")) fail("DOCUMENT_SCOPE_ROOT_INVALID");
  const ownsRoot = rootHandle === null;
  const parent = rootHandle ?? await directory(root); let retired = false;
  const ledger = createPermitLedger({ secret, launcherEpoch, clock });
  // Exactly one replay owner per service: the durable tombstone plus the
  // process-local active reservation, below the same root descriptor.
  const replayOwner = replay ?? createReplayClaims({ rootHandle: parent, launcherEpoch });
  // Admitted invocations: one owned record each holding the verified lease,
  // the composed deadline/retirement signal, the tracked handler work, and
  // every descriptor the invocation opened.  Tracking starts before awaits.
  const active = new Set();
  const closeAll = async (handles) => {
    const results = await Promise.allSettled(handles.filter((handle) => handle).map((handle) => handle.close()));
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
  };
  return Object.freeze({
    async admit({ permit, toolName, ordinaryArguments } = {}) {
      if (retired || !tool(toolName)) fail(retired ? "DOCUMENT_SCOPE_RETIRED" : "DOCUMENT_SCOPE_INVALID");
      // Inspect fixes the opaque ID before a path is derived; consume follows
      // only after the exact manifest has been confined and digested.
      const payload = ledger.inspect(permit); if (payload.toolName !== toolName || !ID.test(payload.operationId)) fail("DOCUMENT_SCOPE_BINDING_MISMATCH");
      let operation, inputs, outputs, lease, claim;
      try {
        operation = await directory(`/proc/self/fd/${parent.fd}/operations/${payload.operationId}`);
        inputs = await directory(`/proc/self/fd/${operation.fd}/inputs`);
        outputs = await directory(`/proc/self/fd/${operation.fd}/outputs`);
        const bytes = await file(operation, "input-manifest.json"); let parsed;
        try { parsed = JSON.parse(bytes); } catch { fail("DOCUMENT_INPUT_MANIFEST_INVALID"); }
        const checked = validateInputManifest(parsed, payload.operationId);
        if (manifestDigest(checked.manifest) !== payload.inputManifestSha256) fail("DOCUMENT_SCOPE_BINDING_MISMATCH");
        lease = ledger.consume({ permit, toolName, ordinaryArguments, inputManifestSha256: checked.sha256 });
        // One replay admission after every complete non-mutating binding
        // check: a bad binding never spends a claim.  The durable tombstone
        // (EEXIST => replay) and the active slot (BUSY before claim) are
        // owned by the replay owner; the router performs no second claim.
        claim = await replayOwner.claim({ operationId: payload.operationId, invocationId: payload.invocationId });
        lease.assertLive(); // post-claim currentness/expiry, before dispatch
        const controller = new AbortController();
        const deadlineMs = Math.max(1, Number((BigInt(lease.payload.expiresAt) - BigInt(clock())) / 1000000n));
        const record = { controller, settled: false, debt: null, extra: [], work: null, settlePromise: null,
          timer: setTimeout(() => controller.abort(Object.assign(new Error("DOCUMENT_SCOPE_EXPIRED"), { code: "DOCUMENT_SCOPE_EXPIRED" })), deadlineMs) };
        record.timer.unref?.();
        active.add(record);
        // One stored settlement promise: concurrent and repeated callers
        // (router, disposal) receive the identical join, and the replay
        // ledger is marked settled only after every actual descriptor close
        // succeeded.
        record.settle = () => {
          record.settlePromise ??= (async () => {
            try {
              await closeAll([inputs, outputs, operation, ...[...record.extra].reverse()]);
              lease.settle();
              // The replay active slot releases only after the admitted
              // handler work and owned descriptor cleanup settled
              // successfully; a cleanup debt retains it until retirement.
              claim.release();
              // The deadline timer is cleared only after actual settlement.
              clearTimeout(record.timer);
              record.settled = true;
              active.delete(record);
            } catch (error) {
              // A cleanup failure retains the invocation (the durable
              // tombstone and the replay slot stay) and the debt escapes to
              // every caller of the same stored promise.
              record.debt = error;
              throw error;
            }
          })();
          return record.settlePromise;
        };
        const leaseHandle = Object.freeze({ operationId: payload.operationId, invocationId: payload.invocationId, manifest: checked.manifest,
          inputs, outputs, signal: controller.signal, assertCurrent() { lease.assertLive(); }, settle: record.settle,
          // Extra descriptors this invocation opened (intermediate
          // directories, input/output files) join the same settlement.
          track(handle) { if (record.settled) fail("DOCUMENT_SCOPE_SETTLED"); record.extra.push(handle); },
          // The admitted handler work joins settlement/disposition; it is the
          // dispatch itself, never the router promise that awaits settle.
          trackWork(work) { if (record.settled) fail("DOCUMENT_SCOPE_SETTLED"); record.work = work; } });
        return leaseHandle;
      } catch (error) {
        // A post-claim no-dispatch failure releases the active slot while the
        // durable tombstone is retained (never treated as safely unspent);
        // a pre-claim failure released it inside the replay owner.
        if (claim) claim.release();
        // A failed admission joins the actual descriptor closes; a close
        // failure is retained debt inside the rejection, never swallowed
        // behind the original admission error.
        const results = await Promise.allSettled([inputs, outputs, operation].filter((handle) => handle).map((handle) => handle.close()));
        const debts = results.filter((result) => result.status === "rejected").map((result) => result.reason);
        if (debts.length) throw Object.assign(new AggregateError([error, ...debts], error.message), { code: error.code });
        throw error;
      }
    },
    async dispose() {
      if (retired) return; retired = true;
      // Service retirement fences admission and the replay owner and composes
      // into every still-active invocation signal.  No second settlement
      // state machine: the existing admitted-work/settlement path is joined.
      replayOwner.fence();
      for (const record of active) {
        clearTimeout(record.timer);
        if (!record.controller.signal.aborted) record.controller.abort(Object.assign(new Error("DOCUMENT_SCOPE_RETIRED"), { code: "DOCUMENT_SCOPE_RETIRED" }));
      }
      // Join the actual admitted handler work first: the invocation-owned
      // descriptors must stay open while the work still executes against
      // them.  Only then settle/close the invocation descriptors.
      const works = await Promise.allSettled([...active].map((record) => record.work ?? Promise.resolve()));
      const settlements = await Promise.allSettled([...active].map((record) => record.settle()));
      const failures = [...works, ...settlements].filter((result) => result.status === "rejected").map((result) => result.reason);
      ledger.retire();
      // Process retirement releases every debt-retained replay slot and
      // reports the replay owner's retained uncertainty debt once.
      const replayDebt = replayOwner.retire();
      if (replayDebt) failures.push(replayDebt);
      // Only an owned root is closed here; a borrowed production root is the
      // main root-lifetime seam's to close, exactly once, after dependents.
      if (ownsRoot) {
        try { await parent.close(); }
        catch (error) { failures.push(error); }
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) {
        const aggregate = new AggregateError(failures, "DOCUMENT_CLEANUP_DEBT");
        aggregate.code = "DOCUMENT_CLEANUP_DEBT";
        throw aggregate;
      }
    },
  });
}
