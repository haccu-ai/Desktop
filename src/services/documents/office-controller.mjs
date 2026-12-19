import { Worker as NativeWorker } from "node:worker_threads";

const LIMIT = 64 * 1024 * 1024;
const limits = Object.freeze({ maxOldGenerationSizeMb: 512, maxYoungGenerationSizeMb: 64, stackSizeMb: 4 });
const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const validateResult = (result) => {
  if (!result || typeof result !== "object" || typeof result.text !== "string" || typeof result.truncated !== "boolean" ||
      (result.reason !== null && typeof result.reason !== "string")) fail("DOCUMENT_OFFICE_INVALID_RESULT");
  return Object.freeze({ text: result.text, truncated: result.truncated, reason: result.reason });
};

// One service-wide bounded Office worker: no queue and no process-wide
// parser.  The admitted format, the immutable input bytes and the fixed
// manifest-resolved parser dependencies are private trusted job data; the
// same worker performs the raw preflight and the entire parse.
export function createOfficeController({ workerUrl, workerData, Worker = NativeWorker, timeoutMs = 120000 } = {}) {
  if (!(workerUrl instanceof URL) || !workerData ||
      typeof workerData.unzipperPath !== "string" || !workerData.unzipperPath.startsWith("/") ||
      typeof workerData.jszipPath !== "string" || !workerData.jszipPath.startsWith("/") ||
      typeof workerData.exceljsPath !== "string" || !workerData.exceljsPath.startsWith("/") ||
      typeof workerData.cheerioPath !== "string" || !workerData.cheerioPath.startsWith("/") ||
      typeof Worker !== "function" || timeoutMs !== 120000) fail("DOCUMENT_OFFICE_INVALID");
  let busy = false, retiring = false, active = null, retireDebt = null;
  // One cached termination/settlement path per active worker lifetime:
  // beginRetire initiates it, quiesce joins the same path and the exact
  // active invocation, and the termination result settles the invocation
  // when it has not already settled — a worker that terminates cleanly
  // without a result can never leave extract() pending under a reported
  // quiescence.  Termination is never independently repeated by the
  // beginRetire/quiesce/message/error races: one physical worker lifetime,
  // one joined termination result.
  let termination = null, onTermination = null, invocation = null, terminationRetirement = false;
  const beginTermination = (viaRetirement) => {
    if (termination) return termination;
    const worker = active;
    if (!worker) return null;
    terminationRetirement = viaRetirement === true;
    termination = Promise.resolve(worker.terminate()).then(
      () => {
        const hook = onTermination;
        onTermination = null;
        // Only a retirement-initiated clean termination settles the still
        // pending invocation with the selected retirement failure: a
        // clean termination initiated by the invocation's own result
        // settlement is joined by that path, never re-labelled.
        if (terminationRetirement) hook?.(null);
      },
      (error) => {
        const hook = onTermination;
        onTermination = null;
        // A failed physical termination is owner debt at quiescence
        // whichever path initiated it; the invocation is settled by the
        // exact path that initiated the termination — bounded and timeout
        // failures combine their original error with the termination
        // error, a retirement-initiated failure settles with the exact
        // termination error.  The rejection is re-thrown so every joining
        // path receives it.
        retireDebt ??= error;
        if (terminationRetirement) hook?.(error);
        throw error;
      },
    );
    // A path that initiates termination without joining it (beginRetire)
    // still marks the rejection handled: the debt and the settlement hook
    // carry the truth, the raw rejection is never unhandled.
    void termination.catch(() => {});
    return termination;
  };
  return Object.freeze({
    async extract(bytes, format, signal) {
      if (retiring) fail("DOCUMENT_OFFICE_RETIRED");
      // Any retained worker termination debt fences successor admission:
      // the prior worker lifetime is explicitly unproved, so the
      // single-worker slot cannot admit a new extract until the controller
      // is retired/recreated — the debt is never silently cleared.
      if (retireDebt) fail("DOCUMENT_OFFICE_RETIRED");
      if (busy) fail("DOCUMENT_OFFICE_BUSY");
      if (!Buffer.isBuffer(bytes) || bytes.byteLength > LIMIT ||
          ![".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp"].includes(format) ||
          !(signal instanceof AbortSignal)) fail("DOCUMENT_OFFICE_INVALID");
      signal.throwIfAborted(); busy = true; let worker;
      try {
        worker = new Worker(workerUrl, { resourceLimits: limits,
          workerData: Object.freeze({ unzipperPath: workerData.unzipperPath, jszipPath: workerData.jszipPath, exceljsPath: workerData.exceljsPath, cheerioPath: workerData.cheerioPath }) }); active = worker;
        const promise = new Promise((resolve, reject) => {
          let done = false;
          let timer, abort;
          const settle = (error, value) => { if (done) return; done = true; clearTimeout(timer); signal.removeEventListener("abort", abort); onTermination = null; error ? reject(error) : resolve(value); };
          // Every settlement path terminates and joins this exact worker
          // through the one cached termination; a failed physical
          // termination makes the invocation reject — on a bounded failure
          // the original code leads and the termination debt rides with it,
          // on a success the debt itself is the failure.
          const settleAfter = (error, value) => {
            const t = beginTermination();
            if (error === null) return t.then(() => settle(null, value), (terminationError) => settle(terminationError));
            return t.then(() => settle(error), (terminationError) => settle(Object.assign(new AggregateError([error, terminationError], error.message), { code: error.code })));
          };
          abort = () => { if (done) return; settleAfter(Object.assign(new Error("DOCUMENT_OFFICE_ABORTED"), { code: "DOCUMENT_OFFICE_ABORTED" }), undefined); };
          timer = setTimeout(() => { if (done) return; settleAfter(Object.assign(new Error("DOCUMENT_OFFICE_TIMEOUT"), { code: "DOCUMENT_OFFICE_TIMEOUT" }), undefined); }, timeoutMs);
          // Retirement termination settlement: the exact active invocation
          // owns this hook.  A clean termination without a result settles
          // it with the selected retirement failure, and a failed
          // termination settles it with the exact termination error.
          onTermination = (terminationError) => {
            if (terminationError) settle(terminationError);
            else settle(Object.assign(new Error("DOCUMENT_OFFICE_RETIRED"), { code: "DOCUMENT_OFFICE_RETIRED" }));
          };
          signal.addEventListener("abort", abort, { once: true });
          worker.once("error", (error) => { if (done) return; settleAfter(error, undefined); });
          // Late messages cannot publish into another invocation because
          // `done` latches the single settlement: once settled, the worker
          // lifetime (and its one termination) is already joined, so a late
          // event is a structural no-op.
          worker.once("message", (value) => {
            if (done) return;
            if (!value || typeof value !== "object" || value.v !== 1 || typeof value.ok !== "boolean") return settleAfter(Object.assign(new Error("DOCUMENT_OFFICE_INVALID"), { code: "DOCUMENT_OFFICE_INVALID" }), undefined);
            if (!value.ok) {
              // Only the worker's bounded codes are trusted; anything else is a contained generic failure.
              const code = ["DOCUMENT_OFFICE_INVALID", "DOCUMENT_OFFICE_LIMIT"].includes(value.code) ? value.code : "DOCUMENT_OFFICE_FAILED";
              return settleAfter(Object.assign(new Error(code), { code }), undefined);
            }
            let result;
            try { result = validateResult(value.result); } catch (error) { return settleAfter(error, undefined); }
            settleAfter(null, result);
          });
          worker.postMessage({ v: 1, bytes, format });
        });
        invocation = promise;
        return await promise;
      } finally { active = null; busy = false; invocation = null; onTermination = null; termination = null; }
    },
    beginRetire() { retiring = true; if (active) beginTermination(true); },
    async quiesce() {
      // A quiesce that finds an active worker retires that worker lifetime:
      // the retirement flag is set before the termination is joined so the
      // successor slot is fenced exactly like the beginRetire path.
      if (active) { retiring = true; beginTermination(true); }
      if (termination) await termination.catch(() => {});
      // The exact active invocation is joined: retirement can never report
      // quiescent while the invocation remains pending.
      if (invocation) await invocation.catch(() => {});
      if (retireDebt) throw retireDebt;
    },
  });
}
