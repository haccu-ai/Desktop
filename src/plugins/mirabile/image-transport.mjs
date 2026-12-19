const LIMIT = 134217728;
const fail = (code) => { throw new Error(code); };
const endpoint = (value) => {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.hostname !== "openrouter.ai" || url.port ||
      url.username || url.password || !["/api/v1/chat/completions", "/api/v1/images"].includes(url.pathname) ||
      url.search || url.hash) fail("MIRA_IMAGE_TRANSPORT_URL_INVALID");
  return url;
};
const contentLength = (headers) => {
  const value = headers.get("content-length");
  if (value === null) return undefined;
  if (!/^(0|[1-9][0-9]*)$/.test(value)) return undefined;
  const size = Number(value);
  return Number.isSafeInteger(size) ? size : undefined;
};

// A single-effect transport guard.  Pi still owns request construction and
// response normalization; this helper neither retries nor buffers JSON.
export function createImageFetch({ fetchFn, signal, assertCurrent, trackWriter } = {}) {
  if (typeof fetchFn !== "function" || !signal || typeof assertCurrent !== "function" ||
      typeof trackWriter !== "function") fail("MIRA_IMAGE_TRANSPORT_INVALID");
  return async function imageFetch(input, init) {
    assertCurrent();
    if (signal.aborted) throw signal.reason || new Error("MIRA_IMAGE_TRANSPORT_ABORTED");
    let request;
    try { request = new Request(input, init); endpoint(request.url); } catch (error) {
      if (error?.message === "MIRA_IMAGE_TRANSPORT_URL_INVALID") throw error;
      fail("MIRA_IMAGE_TRANSPORT_URL_INVALID");
    }
    const headers = new Headers(request.headers);
    headers.delete("openai-organization");
    headers.delete("openai-project");
    const forwarded = new Request(request, { headers, signal });
    assertCurrent();
    const response = await fetchFn(forwarded, { redirect: "error", signal });
    if (!(response instanceof Response)) fail("MIRA_IMAGE_TRANSPORT_RESPONSE_INVALID");
    if (!response.body) return response;
    if ((contentLength(response.headers) ?? 0) > LIMIT) {
      const cancelled = response.body.cancel(new Error("MIRA_IMAGE_TRANSPORT_TOO_LARGE"));
      trackWriter(cancelled);
      await cancelled.catch(() => {});
      fail("MIRA_IMAGE_TRANSPORT_TOO_LARGE");
    }
    let bytes = 0;
    const transform = new TransformStream({
      transform(chunk, controller) {
        if (!(chunk instanceof Uint8Array)) {
          controller.error(new Error("MIRA_IMAGE_TRANSPORT_RESPONSE_INVALID"));
          return;
        }
        bytes += chunk.byteLength;
        if (!Number.isSafeInteger(bytes) || bytes > LIMIT) {
          controller.error(new Error("MIRA_IMAGE_TRANSPORT_TOO_LARGE"));
          return;
        }
        controller.enqueue(chunk);
      },
    });
    const pipe = response.body.pipeTo(transform.writable, { signal });
    pipe.catch(() => {});
    trackWriter(pipe);
    return new Response(transform.readable, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };
}
