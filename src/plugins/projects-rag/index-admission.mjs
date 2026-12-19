import timers from "node:timers/promises";

export const contention = code => code === "MIRA_AUXILIARY_RESOURCE_BUSY" || code === "LOCAL_MODEL_TRANSACTION_BUSY";

const exhausted = new WeakSet();

export async function acquireIndexEmbedding(acquireEmbedding, signal) {
  // Retry only admission, never extraction, an admitted vector request or
  // cleanup. All waits are owned by this exact cancellable source attempt.
  for (let retry = 0; ; retry++) {
    signal.throwIfAborted();
    try { return await acquireEmbedding({ signal }); }
    catch (error) {
      const code = error?.code ?? error?.message;
      if (!contention(code) || error instanceof AggregateError) throw error;
      if (retry === 7) {
        const failure = Object.assign(new Error(code), {code});
        exhausted.add(failure);
        throw failure;
      }
      await timers.setTimeout(250 * 2 ** retry, undefined, { signal }).catch(reason => {
        signal.throwIfAborted();
        throw reason;
      });
    }
  }
}

// Defer exhausted admission only. Never replay extraction errors, admitted
// embedding operations or uncertain cleanup merely because a code matches.
export function deferredAdmission({busyRecoveryMs, keyOf, currentSource, read, enqueue}) {
  const waits = new Map();
  let stopped = false;
  function done(identity) {
    const key = keyOf(identity);
    clearTimeout(waits.get(key)?.timer);
    waits.delete(key);
  }
  function failed(identity, error) {
    if (stopped || !exhausted.has(error)) return done(identity);
    const key = keyOf(identity), count = (waits.get(key)?.count ?? 0) + 1;
    done(identity);
    if (count > 3) return;
    const timer = setTimeout(() => {
      try {
        const record = read(identity.id);
        if (stopped || !currentSource(identity) || record?.status !== "error" ||
            record.error !== error.code || keyOf(record.source) !== key) return done(identity);
        enqueue(identity);
      } catch { done(identity); }
    }, busyRecoveryMs * count);
    timer.unref?.();
    waits.set(key, {timer, count});
  }
  return {done, failed, stop() {
    stopped = true;
    for (const state of waits.values()) clearTimeout(state.timer);
    waits.clear();
  }};
}
