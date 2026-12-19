import { Worker } from "node:worker_threads";

// Never parse untrusted TIFF directories on the host event loop. Only one
// preview can occupy the decoder; join its exit before releasing the slot.
export function createTiffView(deps) {
  let active = false;
  return async function tiffView(bytes, signal) {
    signal.throwIfAborted();
    if (active || bytes.length > 64 * 1024 * 1024) throw new Error("DOCUMENT_LIMIT_EXCEEDED");
    const input = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const worker = new Worker(new URL("./reader-tiff-worker.mjs", import.meta.url), {
      workerData: { input, utif:deps.resolvePublic("utif"), png:deps.resolvePublic("pngjs") },
      transferList:[input],
      resourceLimits:{ maxOldGenerationSizeMb:512, maxYoungGenerationSizeMb:64, stackSizeMb:4 }
    });
    active = true;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(120000)]);
    let abort;
    try {
      const result = await new Promise((resolve, reject) => {
        abort = () => reject(deadline.reason);
        deadline.addEventListener("abort", abort, {once:true});
        worker.once("message", resolve);
        worker.once("error", reject);
        worker.once("exit", () => reject(new Error("DOCUMENT_INPUT_INVALID")));
      });
      if (!(result instanceof Uint8Array) || result.byteLength > 64 * 1024 * 1024 ||
          !Buffer.from(result.buffer, result.byteOffset, 8).equals(Buffer.from("89504e470d0a1a0a","hex")))
        throw new Error("DOCUMENT_INPUT_INVALID");
      return Buffer.from(result.buffer, result.byteOffset, result.byteLength);
    } finally {
      deadline.removeEventListener("abort", abort);
      await worker.terminate();
      active = false;
    }
  };
}
