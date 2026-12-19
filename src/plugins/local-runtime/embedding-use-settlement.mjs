const fail = code => Object.assign(new Error(code), { code });

// R07 same-owner extraction: private settlement/debt/retirement predicates
// and the resident retirement settlement path under the embedding-use owner.
// No resource/child/reservation ownership: every function operates on the
// explicit value objects and the owner-state bundle supplied by
// createEmbeddingUse (attempt/resident are mutated only through that bundle;
// the retirements memo lives here and dies with this owner instance).
export function createEmbeddingUseSettlement({ auxiliary, track, recordFailure, retainedFailure, state }) {
  // state: the owner bundle { attempt, resident } (mutable, owned by createEmbeddingUse).
  const retirements = new WeakMap();
  function cleanupDebt(error) { const seen = new Set(), todo = [error]; while (todo.length) { const value = todo.pop(); if (!value || typeof value !== "object" || seen.has(value)) continue; seen.add(value); if (value.code === "MIRA_AUXILIARY_PROCESS_CLEANUP_DEBT") return true; for (const key of ["errors", "cleanupErrors"]) if (Array.isArray(value[key])) todo.push(...value[key]); } return false; }
  async function settle(promises, message) { const results = await Promise.allSettled([...promises].filter(Boolean)); const errors = results.filter(value => value.status === "rejected").map(value => value.reason); if (errors.length) throw new AggregateError(errors, message); }
  // An expected owner-retirement abort is a use's completion, not cleanup
  // debt: it surfaces as a bare MIRA_EMBEDDING_RETIRED reason or nested in
  // the use-settle aggregate.  Any other rejection on a use's release path
  // is a genuine failure and still reports.
  const retirementReason = (error) => {
    if (!error || typeof error !== "object") return false;
    if (error.code === "MIRA_EMBEDDING_RETIRED") return true;
    if (error instanceof AggregateError) return error.errors.every(retirementReason);
    return false;
  };
  async function retireResident(error = null, expectedRetirement = false) {
    const value = state.resident;
    if (!value || retirements.has(value)) return retirements.get(value);
    const retiring = track((async () => {
      let original = error;
      const combine = (first, second) => !first || first === second
        ? second : new AggregateError([first, second], first.message);
      try { value.child.retire(); }
      catch (cause) { original = combine(original, cause); }
      // An explicit incarnation retirement aborts the launch observation, not
      // the already-owned physical child cleanup.  Join its exact carried
      // settlement; a self-exit or any failure outside that owned tail still
      // remains the real retained failure.
      let physical;
      if (expectedRetirement) {
        // Observe the U13 settlement first.  A carried physical tail remains
        // the lower cleanup witness, but must not replace the rejected
        // settlement that selected it.
        try {
          await value.child.settled;
          physical = value.child.settled;
        } catch (cause) {
          original = combine(original, cause);
          physical = cause?.physicalSettlement ?? value.child.settled;
        }
      } else {
        physical = error?.physicalSettlement ?? value.child.settled;
      }
      if (!(physical instanceof Promise)) {
        recordFailure(fail("MIRA_EMBEDDING_PRODUCER_CONTRACT_INVALID"));
        throw retainedFailure();
      }
      const notifyDebt = cause => {
        try { auxiliary.markCleanupDebt({ transition: null, reservation: value.reservation }, cause); }
        catch (notification) { return combine(cause, notification); }
        return cause;
      };
      // Publish already-known debt now.  U13 may append further cleanup
      // evidence while physical is pending, so this is not the release check.
      if (cleanupDebt(original)) original = notifyDebt(original);
      const checkedPhysical = physical.then(
        result => {
          // This continuation is causally after the actual U13 tail and
          // before the facade/lower owner can remove U.  Never substitute a
          // fulfilled placeholder or inspect only the earlier error snapshot.
          if (cleanupDebt(original)) {
            original = notifyDebt(original);
            throw original;
          }
          return result;
        },
        cause => {
          original = notifyDebt(combine(original, cause));
          throw original;
        },
      );
      const release = auxiliary.releaseAfterSettlement(value.reservation, checkedPhysical);
      try {
        const outcomes = await Promise.allSettled([checkedPhysical, release]);
        const rejected = outcomes.find(({ status }) => status === "rejected");
        if (rejected) throw rejected.reason;
        // The explicit owner retirement also revokes S-APP's operational
        // capability. Its unavailable/aborted report is expected only here,
        // after the actual carried physical tail has passed both joins.
        const ownedRetirementReason = cause => {
          if (cause instanceof AggregateError) return cause.errors.length > 0 && cause.errors.every(ownedRetirementReason);
          return ["MIRA_EMBEDDING_RETIRED", "MIRA_AUXILIARY_UNAVAILABLE", "MIRA_AUXILIARY_PROCESS_ABORTED"].includes(cause?.code ?? cause?.message);
        };
        const ownedExpectedCancellation = expectedRetirement &&
          ownedRetirementReason(original) && !cleanupDebt(original);
        if (original && !ownedExpectedCancellation) throw original;
        if (state.resident === value) state.resident = null;
      } catch (cause) { recordFailure(cause); throw retainedFailure(); }
    })());
    retirements.set(value, retiring);
    return retiring;
  }
  return Object.freeze({ cleanupDebt, settle, retirementReason, retireResident });
}
