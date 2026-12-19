const unavailable = () => { throw new Error('MIRA_LOCAL_COUNT_UNAVAILABLE'); };

// Constructed from the same admitted immutable local target-use/router handle.
export function createNativeInputCounter({ router, nativeModelId, assertCurrent }) {
  if (!router || typeof router.request !== 'function' || typeof nativeModelId !== 'string'
    || !nativeModelId || typeof assertCurrent !== 'function') unavailable();
  return async function countPayload(payload, { signal } = {}) {
    signal?.throwIfAborted(); assertCurrent();
    if (!payload || payload.model !== nativeModelId) unavailable();
    let response, reader;
    try {
      response = await router.request('/v1/chat/completions/input_tokens', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload), redirect: 'error', signal,
      });
      signal?.throwIfAborted(); assertCurrent();
      if (!response.ok || !response.body) unavailable();
      reader = response.body.getReader();
      const chunks = []; let bytes = 0;
      while (true) {
        const part = await reader.read();
        signal?.throwIfAborted(); assertCurrent();
        if (part.done) break;
        bytes += part.value.byteLength; if (bytes > 65536) unavailable();
        chunks.push(part.value);
      }
      const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
      if (!value || !Number.isSafeInteger(value.input_tokens) || value.input_tokens < 0) unavailable();
      signal?.throwIfAborted(); assertCurrent();
      return value.input_tokens;
    } catch {
      signal?.throwIfAborted();
      unavailable();
    } finally {
      if (reader) { try { await reader.cancel(); } catch {} reader.releaseLock(); }
      else { try { await response?.body?.cancel(); } catch {} }
    }
  };
}
