const networkCodes = new Set(["ECONNREFUSED", "ECONNRESET", "EPIPE", "ETIMEDOUT", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);
const code = error => error?.code || error?.cause?.code;

// This only observes Pi's public fetch/onResponse seam. Pi retains retry,
// streaming and result ownership, and the original response/error objects.
export function createNativeFailureObserver({ fetchFn = globalThis.fetch, onResponse, signal, onFailure } = {}) {
  if (typeof fetchFn !== "function" || !(onResponse === undefined || typeof onResponse === "function") || typeof onFailure !== "function") throw new TypeError("MIRAGE_NATIVE_FAILURE_INVALID");
  let attempted = false, lastStatus = null, networkFailure = false, callbackFailure = false, finished = false, finishPromise;
  async function fetch(...args) {
    attempted = true; lastStatus = null; networkFailure = false;
    try { const response = await Reflect.apply(fetchFn, this, args); lastStatus = Number.isInteger(response?.status) ? response.status : null; return response; }
    catch (error) { networkFailure = networkCodes.has(code(error)); throw error; }
  }
  async function response(...args) {
    if (!onResponse) return undefined;
    try { return await Reflect.apply(onResponse, this, args); }
    catch (error) { callbackFailure = true; throw error; }
  }
  return Object.freeze({ fetch, onResponse: response, finish(message) {
    return finishPromise ||= Promise.resolve().then(async () => {
      if (finished) return; finished = true;
      const failed = !signal?.aborted && message?.stopReason === "error" && attempted && !callbackFailure &&
        (networkFailure || lastStatus >= 500 && lastStatus <= 599 || lastStatus >= 200 && lastStatus <= 299);
      if (failed) await onFailure(Object.freeze({ attempted, lastStatus, networkFailure, callbackFailure }));
    });
  } });
}
