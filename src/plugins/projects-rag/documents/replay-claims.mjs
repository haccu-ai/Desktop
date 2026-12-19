import { constants } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { DocumentScopeError } from "./operation-permit.mjs";

const ID = /^[0-9a-f]{32}$/;
const SENTINEL = "MIRA_DOCUMENT_REPLAY_CLAIM_V1\n";
const fail = (code) => { throw new DocumentScopeError(code); };

// Documents replay-claims owner: the durable same-invocation tombstone plus
// the process-local active-reservation slot (R9-CAP01).
//
// Durable identity, descriptor-relative under the one retained root handle:
//   <MIRA_DOCUMENT_ROOT>/scope-epochs/<launcherEpoch>/invocations/<operationId>/<invocationId>.claim
//
// The durable tombstone is the exactly-once authority for an invocation
// identity and is whole-epoch: no pruner, no recycling.  The active slot is
// backpressure only.  Terminal paths (U3-S3 / R9):
//   - BUSY / local duplicate: rejected before the durable claim, zero effect,
//     safely unclaimed (same current/unexpired permit may retry);
//   - definite pre-create failure: slot released, zero dispatch, safely
//     unclaimed (retry after fault removal succeeds);
//   - EEXIST at exclusive create: replay (never safely unspent);
//   - write/sync uncertainty after exclusive create: zero dispatch, slot
//     released, claim artifact and cleanup debt retained (never unclaimed);
//   - durable success then post-claim rejection: slot released, tombstone
//     retained;
//   - after dispatch: the slot is held until the stored invocation
//     settlement completes; descriptor/cleanup debt retains it until process
//     retirement.
export function createReplayClaims({ rootHandle, launcherEpoch, maximumActive = 8192 } = {}) {
  if (!rootHandle || !Number.isSafeInteger(rootHandle.fd)) fail("DOCUMENT_REPLAY_CLAIM_INVALID");
  if (!ID.test(launcherEpoch)) fail("DOCUMENT_REPLAY_CLAIM_INVALID");
  if (!Number.isSafeInteger(maximumActive) || maximumActive < 1) fail("DOCUMENT_REPLAY_CLAIM_INVALID");
  let retired = false;
  let cleanupDebt = null;
  // invocationId -> slot.  Reserved before the durable claim; released on
  // every no-dispatch terminal path; held across dispatch until settlement.
  const active = new Map();
  // Descriptor-relative private 0700 no-follow directory: create if absent
  // (syncing the parent as it is introduced), adopt if present, never follow
  // a symlinked final component.
  const directory = async (baseFd, name) => {
    try {
      return await open(`/proc/self/fd/${baseFd}/${name}`, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      try {
        await mkdir(`/proc/self/fd/${baseFd}/${name}`, { mode: 0o700 });
      } catch (mkdirError) {
        if (mkdirError?.code !== "EEXIST") throw mkdirError;
      }
      // P7 R30-P7-P1-001: from this successful open the helper holds sole
      // local ownership of the child until it returns it; a failed
      // settlement closes the child exactly once and never returns it.
      const child = await open(`/proc/self/fd/${baseFd}/${name}`, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      // The newly introduced directory is durable only after its parent is
      // synced; the borrowed root is never closed by this owner.
      let parent = null;
      let primary = null;
      let closeRejected = false;
      const closeFailures = [];
      try {
        parent = await open(`/proc/self/fd/${baseFd}`, constants.O_RDONLY | constants.O_DIRECTORY);
        await parent.sync();
      } catch (error) {
        primary = error;
      }
      if (parent !== null) {
        try { await parent.close(); }
        catch (error) { closeRejected = true; if (primary === null) primary = error; else closeFailures.push(error); }
      }
      if (primary === null) return child;
      try { await child.close(); }
      catch (error) { closeRejected = true; closeFailures.push(error); }
      // A rejected or physically unsettled close retains reportable
      // cleanup debt through owner retirement (even for a pre-exclusive-
      // claim failure); a physically clean unwind leaves the invocation
      // identity unspent and retryable after fault removal.
      if (closeRejected) {
        cleanupDebt ??= new AggregateError([primary, ...closeFailures], primary.message);
        throw Object.assign(new AggregateError([primary, ...closeFailures], primary.message), { code: primary.code });
      }
      throw primary;
    }
  };
  return Object.freeze({
    async claim({ operationId, invocationId } = {}) {
      if (retired) fail("DOCUMENT_SCOPE_RETIRED");
      if (!ID.test(operationId) || !ID.test(invocationId)) fail("DOCUMENT_REPLAY_CLAIM_INVALID");
      // Pre-claim backpressure: a local duplicate or a full active set is a
      // bounded BUSY with no durable effect; the permit stays unclaimed.
      if (active.has(invocationId) || active.size >= maximumActive) fail("DOCUMENT_SCOPE_BUSY");
      const slot = {};
      active.set(invocationId, slot);
      const release = () => { if (active.get(invocationId) === slot) active.delete(invocationId); };
      const opened = [];
      const claimCloseFailures = [];
      let created = false;
      try {
        const scopeEpochs = await directory(rootHandle.fd, "scope-epochs"); opened.push(scopeEpochs);
        const epoch = await directory(scopeEpochs.fd, launcherEpoch); opened.push(epoch);
        const invocations = await directory(epoch.fd, "invocations"); opened.push(invocations);
        const operation = await directory(invocations.fd, operationId); opened.push(operation);
        let claimHandle;
        try {
          claimHandle = await open(`/proc/self/fd/${operation.fd}/${invocationId}.claim`, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        } catch (error) {
          if (error?.code === "EEXIST") throw new DocumentScopeError("DOCUMENT_SCOPE_REPLAY");
          throw error; // definite pre-create failure: nothing was created
        }
        created = true;
        try {
          await claimHandle.writeFile(SENTINEL);
          await claimHandle.sync();
        } catch (error) {
          // P7 R30-P7-P1-001: the claimed handle is tracked through
          // write/sync/close and closed exactly once on a post-create
          // failure; the durable tombstone remains and the uncertainty
          // debt is retained, with no effect or replay.
          try { await claimHandle.close(); }
          catch (closeError) { claimCloseFailures.push(closeError); }
          throw error;
        }
        await claimHandle.close();
        // The containing directory and every introduced parent are synced
        // (and only then closed) before the claim can authorize post-claim
        // dispatch; the borrowed root itself is never closed here.
        for (const handle of opened) {
          try { await handle.sync(); } finally { await handle.close(); }
        }
        return Object.freeze({ release, invocationId });
      } catch (error) {
        const closes = await Promise.allSettled(opened.map((handle) => handle.close()));
        const debts = closes.filter((result) => result.status === "rejected").map((result) => result.reason).concat(claimCloseFailures);
        release();
        if (!created) {
          // Definite pre-create no-claim failure: the invocation is safely
          // unclaimed and the original error code escapes unchanged.
          if (debts.length) throw Object.assign(new AggregateError([error, ...debts], error.message), { code: error.code });
          throw error;
        }
        // Post-create write/sync uncertainty: zero dispatch, the claim
        // artifact is retained and the physical state is uncertain, so the
        // invocation is never treated as safely unspent.
        cleanupDebt ??= debts.length ? new AggregateError([error, ...debts], error.message) : error;
        throw error;
      }
    },
    // Fence new claims (service disposal / process retirement begin).
    fence() { retired = true; },
    // Process retirement: release every remaining active slot and report the
    // retained uncertainty debt exactly once.
    retire() {
      retired = true;
      active.clear();
      const debt = cleanupDebt;
      cleanupDebt = null;
      return debt;
    },
    get activeCount() { return active.size; },
  });
}
