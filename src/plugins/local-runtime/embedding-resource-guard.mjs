const unavailable = code => Object.assign(new Error(code), { code });

// The guard is deliberately tied to one admitted child/reservation pair.  It
// samples before publication and never tries to evict unrelated primary work.
export async function startEmbeddingResourceGuard({ child, reservation, observe, readFreeRam, onFailure, signal } = {}) {
  if (!child || typeof child.observeMemory !== "function" || !reservation ||
    typeof observe !== "function" || typeof readFreeRam !== "function" ||
    typeof onFailure !== "function") {
    throw unavailable("MIRA_AUXILIARY_RESOURCE_UNAVAILABLE");
  }
  const controller = new AbortController();
  const joined = AbortSignal.any([controller.signal, signal].filter(Boolean));
  let failure = null;
  let sampling;

  const sample = async () => {
    joined.throwIfAborted();
    try {
      const memory = await child.observeMemory({ signal: joined });
      joined.throwIfAborted();
      const freeRamBytes = await readFreeRam({ signal: joined });
      const value = await observe(reservation, {
        ownedRssBytes: memory?.rssBytes ?? memory?.ownedRssBytes,
        freeRamBytes,
      });
      return Object.freeze({ ...value, memory: Object.freeze({ ...memory }), freeRamBytes });
    } catch (error) {
      if (joined.aborted) throw error;
      failure ||= error;
      if (await onFailure(failure) === "idle-released") failure = null;
      throw error;
    }
  };

  const run = async () => {
    while (!joined.aborted) {
      await new Promise(resolve => {
        let timer;
        const done = () => {
          clearTimeout(timer);
          joined.removeEventListener("abort", done);
          resolve();
        };
        timer = setTimeout(done, 50);
        timer.unref?.();
        joined.addEventListener("abort", done, { once: true });
      });
      if (!joined.aborted) await sample();
    }
  };

  // This first sample is part of admission.  A caller cannot receive a live
  // endpoint before the same child/reservation pair has passed it.
  await sample();
  sampling = run();
  sampling.catch(() => {});
  return Object.freeze({
    sample,
    beginRetire() { controller.abort(unavailable("MIRA_EMBEDDING_RETIRED")); },
    async quiesce() {
      controller.abort(unavailable("MIRA_EMBEDDING_RETIRED"));
      await sampling.catch(error => {
        if (!joined.aborted) throw error;
      });
      if (failure) throw failure;
    },
  });
}
