const fail = (code) => { const error = new Error(code); error.code = code; throw error; };

// The service-owned OCR factory.  Each admitted extraction gets one operation
// that lazily acquires exactly one real Tesseract worker, reuses it across the
// document's selected pages, and is terminated (joined) exactly once.  The
// admitted cancellation signal is registered before creation/recognition
// awaits; an abort never terminates another invocation's worker.
export function createOcrWorker(deps) {
  if (!deps || typeof deps.requirePublic !== "function") fail("DOCUMENT_OCR_INVALID");
  const { createWorker } = deps.requirePublic("tesseract.js");
  const eng = deps.requirePublic("@tesseract.js-data/eng");
  const retained = new Set();
  let retired = false; let serviceTerminal = null;
  const expiredError = () => Object.assign(new Error("DOCUMENT_OPERATION_EXPIRED"), { code: "DOCUMENT_OPERATION_EXPIRED" });
  const retiredError = () => Object.assign(new Error("DOCUMENT_OCR_RETIRED"), { code: "DOCUMENT_OCR_RETIRED" });
  const createOperation = ({ signal } = {}) => {
    if (retired) throw retiredError();
    if (!(signal instanceof AbortSignal)) fail("DOCUMENT_OCR_INVALID");
    let creation = null; let terminal = null;
    const operation = Object.freeze({
      recognize(bytes) {
        if (terminal || retired) return Promise.reject(retiredError());
        if (signal.aborted) return Promise.reject(expiredError());
        if (creation === null) {
          // The actual worker is created only once for this admitted
          // operation and retained until creation and termination settle.
          // Tesseract can report initialization failure through errorHandler
          // without rejecting createWorker. Never claim a join without a receipt.
          creation = new Promise((resolve, reject) => {
            createWorker("eng", 1, { langPath: eng.langPath, gzip: eng.gzip,
              errorHandler: () => reject(new Error("DOCUMENT_OCR_INITIALIZATION_FAILED")),
            }).then(resolve, reject);
          });
          retained.add(operation);
        }
        const work = creation.then((active) => {
          // Termination started before creation settled: never start a
          // tesseract job into a worker that is being torn down.
          if (terminal) return Promise.reject(retiredError());
          return active.recognize(bytes).then((result) => result.data.text.trim());
        });
        // Cancellation is registered before the creation/recognition await:
        // the admitted signal rejects the in-flight recognition without
        // terminating the worker (terminate owns that join).
        return new Promise((resolve, reject) => {
          const onAbort = () => reject(expiredError());
          if (signal.aborted) return onAbort();
          signal.addEventListener("abort", onAbort, { once: true });
          work.then((value) => { signal.removeEventListener("abort", onAbort); resolve(value); },
            (error) => { signal.removeEventListener("abort", onAbort); reject(error); });
        });
      },
      // One once-only shared termination promise: joins the real worker (or a
      // failed/unfinished creation) and releases the service's retention.
      terminate() {
        if (terminal) return terminal;
        terminal = (async () => {
          if (creation !== null) {
            const active = await creation;
            // Tesseract 7 discards Node's termination promise. Observe exit
            // before asking it to stop. threadId -1 means exit already ran.
            const { worker } = active;
            const exited = worker?.threadId === -1 ? Promise.resolve()
              : typeof worker?.once === "function" ? new Promise(resolve => worker.once("exit", resolve)) : null;
            await active.terminate();
            if (!exited) fail("DOCUMENT_OCR_EXIT_UNCONFIRMED");
            await exited;
          }
          // Retain any rejected terminal so service shutdown also reports it.
          retained.delete(operation);
        })();
        return terminal;
      },
    });
    return operation;
  };
  return Object.freeze({ createOperation,
    // Service termination fences new operations and joins every actually
    // retained worker/creation promise; the outcome is not swallowed.
    terminate() {
      if (serviceTerminal) return serviceTerminal;
      retired = true;
      serviceTerminal = (async () => {
        const operations = [...retained];
        const results = await Promise.allSettled(operations.map((operation) => operation.terminate()));
        const failure = results.find((result) => result.status === "rejected");
        if (failure) throw failure.reason;
      })();
      return serviceTerminal;
    },
  });
}
