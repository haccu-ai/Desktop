const failure = (code, cause) => Object.assign(new Error(code), { code, cause });
const unavailable = () => failure("HOST_EFFECT_UNAVAILABLE");

// One physical ledger. A reported cleanup debt remains a live entry until that exact
// operation really settles; reporting is deliberately not a release mechanism.
export function createHostEffects({
  assertIncarnation = () => {},
  retirementSignal,
  readAccess = () => null,
  readRegistryState = () => null,
} = {}) {
  const entries = new Map(),
    known = new WeakMap();
  let serial = 0,
    retiring = false;
  const assertLive = () => {
    assertIncarnation();
    if (retiring || retirementSignal?.aborted) throw unavailable();
  };
  function begin({ run, kind, signal } = {}) {
    assertLive();
    if (
      !run ||
      typeof run.conversationId !== "string" ||
      !run.conversationId ||
      typeof run.assertCurrent !== "function" ||
      typeof run.trackEffect !== "function" ||
      typeof run.markCleanupDebt !== "function" ||
      !["list", "read", "write", "run"].includes(kind)
    )
      throw unavailable();
    return acquire(run.conversationId,kind,signal,run);
  }
  // Explicit editor actions have no model run. They still occupy the same
  // physical ledger and are fenced by access epoch and registry revision.
  function beginEditor(conversationId,kind,signal) {
    assertLive();
    if(typeof conversationId!=="string" || !conversationId || !["read","write"].includes(kind) ||
       !(signal instanceof AbortSignal))throw unavailable();
    return acquire(conversationId,kind,signal,null);
  }
  function acquire(conversationId,kind,signal,run) {
    run?.assertCurrent();
    const access = readAccess(conversationId);
    const state = readRegistryState();
    if (
      !access ||
      !state?.available ||
      state.mutating ||
      state.blocked ||
      signal?.aborted ||
      run?.signal?.aborted
    )
      throw unavailable();
    const controller = new AbortController();
    const joined = AbortSignal.any([
      controller.signal,
      ...(retirementSignal ? [retirementSignal] : []),
      ...(signal ? [signal] : []),
      ...(run?.signal ? [run.signal] : []),
    ]);
    const id = ++serial;
    let released = false,
      debt,
      settle,
      reportDebt;
    const releasedPromise = new Promise((resolve) => {
      settle = resolve;
    });
    const debtReported = new Promise((resolve) => {
      reportDebt = resolve;
    });
    const entry = {
      id,
      conversationId,
      epoch: access.epoch,
      mode: access.mode,
      revision: state.revision,
      kind,
      run,
      controller,
      joined,
      scope: null,
      get released() {
        return released;
      },
      get debt() {
        return debt;
      },
    };
    const lease = Object.freeze({
      id,
      conversationId,
      kind,
      signal: joined,
      assertCurrent() {
        assertLive();
        run?.assertCurrent();
        const current = readAccess(conversationId),
          currentState = readRegistryState();
        if (
          released ||
          joined.aborted ||
          !current ||
          current.epoch !== entry.epoch ||
          current.mode !== entry.mode ||
          !currentState?.available ||
          currentState.mutating ||
          currentState.blocked ||
          currentState.revision !== entry.revision
        )
          throw unavailable();
      },
      setScope(scope) {
        if (released || entry.scope !== null || !scope || typeof scope !== "object")
          throw unavailable();
        const paths = Array.isArray(scope.paths) ? scope.paths.map((path) => String(path)) : [];
        const identities = Array.isArray(scope.identities)
          ? scope.identities.map((identity) => Object.freeze({ ...identity }))
          : [];
        entry.scope = Object.freeze({
          paths: Object.freeze(paths),
          identities: Object.freeze(identities),
        });
      },
      async release() {
        if (released) return releasedPromise;
        released = true;
        entries.delete(id);
        settle();
        return releasedPromise;
      },
      markDebt(error) {
        if (released || debt) return;
        debt = error instanceof Error ? error : failure("HOST_EFFECT_CLEANUP_DEBT", error);
        controller.abort(debt);
        try {
          run?.markCleanupDebt(debt);
        } catch (callbackError) {
          debt = new AggregateError([debt, callbackError], debt.message);
        }
        reportDebt(debt);
      },
      released: releasedPromise,
    });
    entry.lease = lease;
    entry.releasedPromise = releasedPromise;
    entry.debtReported = debtReported;
    entries.set(id, entry);
    known.set(lease, entry);
    try {
      run?.trackEffect(releasedPromise);
    } catch (error) {
      controller.abort(error);
      void lease.release();
      throw error;
    }
    return lease;
  }
  function hasActive() {
    assertLive();
    return entries.size > 0;
  }
  function cancelWhere(predicate, reason = unavailable()) {
    const affected = Object.freeze(
      [...entries.values()].filter((entry) => predicate(entry.lease, entry)),
    );
    for (const entry of affected) entry.controller.abort(reason);
    return affected.map((entry) => entry.lease);
  }
  async function join(leases) {
    const selected = Object.freeze([...(leases ?? [])]);
    const results = await Promise.all(
      selected.map((lease) => {
        const entry = known.get(lease);
        if (!entry) return Promise.resolve();
        if (entry.debt) return Promise.reject(entry.debt);
        return Promise.race([
          entry.releasedPromise,
          entry.debtReported.then((debt) => Promise.reject(debt)),
        ]).then(() => {
          if (entry.debt) throw entry.debt;
        });
      }),
    );
    return results;
  }
  function beginRetire() {
    if (retiring) return;
    retiring = true;
    for (const entry of entries.values()) entry.controller.abort(unavailable());
  }
  async function quiesce() {
    const pending = [...entries.values()];
    const outcomes = await Promise.allSettled(
      pending.map((entry) =>
        entry.debt
          ? Promise.reject(entry.debt)
          : Promise.race([
              entry.releasedPromise,
              entry.debtReported.then((debt) => Promise.reject(debt)),
            ]),
      ),
    );
    const failures = outcomes
      .filter((outcome) => outcome.status === "rejected")
      .map((outcome) => outcome.reason);
    if (failures.length) throw new AggregateError(failures, "HOST_EFFECT_CLEANUP_DEBT");
  }
  return Object.freeze({ begin, beginEditor, cancelWhere, join, hasActive, beginRetire, quiesce });
}
