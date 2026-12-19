import { createRequire } from "node:module";
import { parentPort, workerData } from "node:worker_threads";
import { tiffFrames } from "./documents/tiff.mjs";

const require = createRequire(import.meta.url);
const { input, utif, png } = workerData;
const signature = Buffer.from(input, 0, 4).toString("hex");
if (signature !== "49492a00" && signature !== "4d4d002a") throw new Error("DOCUMENT_INPUT_INVALID");
// UTIF can silently pad missing strip data. Reject invalid ranges and
// oversized tile/sampling metadata before it allocates a decode buffer.
function checkStorage(frame) {
  const offsets = frame.t273 ?? frame.t324;
  const sizes = frame.t279 ?? frame.t325;
  const positive = value => Number.isSafeInteger(value) && value > 0;
  const tw = frame.t322?.[0], th = frame.t323?.[0];
  if (!Array.isArray(offsets) || !offsets.length || sizes?.length !== offsets.length ||
      offsets.some((at,i) => !positive(at) || !positive(sizes[i]) || at + sizes[i] > input.byteLength) ||
      (frame.t322 && (!positive(tw) || !positive(th) || tw * th > 40_000_000)) ||
      (frame.t258 && (frame.t258.length > 4 || frame.t258.some(bits => !positive(bits) || bits > 32))) ||
      (frame.t277 && (!positive(frame.t277[0]) || frame.t277[0] > 4)))
    throw new Error("DOCUMENT_INPUT_INVALID");
}

const image = tiffFrames(input, require(utif), require(png).PNG, 1).png(0, checkStorage);
if (image.length > 64 * 1024 * 1024) throw new Error("DOCUMENT_LIMIT_EXCEEDED");
parentPort.postMessage(image);
