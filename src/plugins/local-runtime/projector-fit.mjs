// The standalone fit tool does not include mtmd. Keep the vendor's device
// order and margins; never infer a reservation from the projector file size.
const MiB = 1024 ** 2;
const invalid = () => { throw new Error("PHASE3_CYCLE_B_MEMORY_ESTIMATE_INVALID"); };
const bytes = value => Number.isSafeInteger(value) && value >= 0;
const sum = (a, b) => bytes(a) && bytes(b) && bytes(a + b) ? a + b : invalid();

// undefined: no previous observation; null: explicitly observed text-only.
export function assertPlannedProjector(expected, current) {
  if (expected !== undefined && JSON.stringify(expected) !== JSON.stringify(current ?? null))
    throw new Error("LOCAL_MODEL_PROJECTOR_CHANGED");
}

export function projectorFailure(error) {
  return error?.code === "LOCAL_MODEL_PROJECTOR_UNAVAILABLE" || error?.message === "LOCAL_MODEL_PROJECTOR_CHANGED";
}

export function projectorPlanner(resolve, runFacts) {
  let last;
  return async ({ facts, selectedDeviceIds, devices }, signal) => {
    signal?.throwIfAborted();
    const file = await resolve(facts, signal);
    signal?.throwIfAborted();
    if (!file) { last = undefined; return null; }
    const names = selectedDeviceIds.map(id => devices.find(d => d.id === id)?.name);
    if (names.some(name => !name) || new Set(names).size !== names.length) invalid();
    // A vendor-rejected pair is text-only for this identity, not a saved preference.
    // A replacement of either file or a new runtime must ask mtmd again.
    const measure = async (current, retry) => {
      const key = JSON.stringify([facts.canonicalFile, facts.members, current, selectedDeviceIds, names]);
      if (last?.key === key) return last.unusable ? null : last;
      const device = names[0] ?? "none";
      let result, failure;
      try { result = await runFacts(["projector", current.path, device, facts.canonicalFile], { signal }); }
      catch (error) { failure = error; }
      signal?.throwIfAborted();
      const observed = await resolve(facts, signal);
      signal?.throwIfAborted();
      if (JSON.stringify(observed) !== JSON.stringify(current)) {
        if (!observed) { last = undefined; return null; }
        if (!retry || observed.path !== current.path) invalid();
        return measure(observed, false);
      }
      if (failure) throw failure;
      if (result.exitCode === 3) { last = { key, unusable: true }; return null; }
      let usage;
      try { usage = JSON.parse(result.stdout); } catch { invalid(); }
      const { host, accelerator, margin, maxTokens, nonCausal } = usage ?? {};
      if (![host, accelerator, margin].every(bytes) || !sum(host, accelerator) ||
          (!names.length && accelerator) || !Number.isSafeInteger(maxTokens) || maxTokens < -1 || typeof nonCausal !== "boolean") invalid();
      last = Object.freeze({ key, file: current, device, host, accelerator, margin, maxTokens, nonCausal });
      return last;
    };
    try { return await measure(file, true); }
    catch (error) {
      signal?.throwIfAborted();
      // Retain the native diagnostic without returning its paths to the UI.
      throw Object.assign(new Error(error.message, { cause: error }), { code: "LOCAL_MODEL_PROJECTOR_UNAVAILABLE" });
    }
  };
}

export function projectorTarget(projector, selected, hostMargin) {
  if (!selected.length) {
    if (!Number.isFinite(hostMargin) || hostMargin < 0) invalid();
    return String(Math.ceil(sum(Math.ceil(hostMargin), projector?.host ?? 0) / MiB));
  }
  if (!projector) return null;
  if (selected[0].name !== projector.device) invalid();
  return selected.map(({ name }) => Math.ceil(sum(projector.margin,
    name === projector.device ? projector.accelerator : 0) / MiB)).join(",");
}

export function withProjector(rows, projector) {
  if (!projector) return rows;
  return Object.freeze(rows.map(row => {
    const added = row.name === "Host" ? projector.host : row.name === projector.device ? projector.accelerator : 0;
    return added ? Object.freeze({ ...row, projectorMiB: Math.ceil(added / MiB),
      upperBytes: sum(row.upperBytes, added) }) : row;
  }));
}
