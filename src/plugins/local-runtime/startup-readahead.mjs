// Called only after a qualified, unloaded target has received a load request.
// The vendor populates the mapping from the front. One optional reader works
// ahead on the same first GGUF. No extra readers for shards or projectors.
export async function duringStartupLoad(warm, handle, signal, wait) {
  const target = handle?.members?.[0]?.target;
  if (!warm || signal?.aborted || !target || !/^\/mnt\/[a-z]\//u.test(target.path) ||
      !Number.isSafeInteger(target.size) || target.size < 128 * 1024 ** 2) return wait();
  const stop = new AbortController();
  const combined = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  // A missing helper or unsupported filesystem never changes load truth.
  const reader = Promise.resolve().then(() => warm(target, combined)).catch(() => {});
  try { return await wait(); }
  finally { stop.abort(); await reader; }
}
