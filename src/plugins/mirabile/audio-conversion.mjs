import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { freemem } from "node:os";
import { join } from "node:path";
import { holdNativeInput } from "./native-inputs.mjs";

const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};

// One 50ms OS-memory observation loop over the loading/running
// window.  It passes actual OS free memory plus the child's actual owned RSS
// to the same auxiliary.observe; overlapping samples are joined, never
// stacked; a missing/invalid/stale or over-envelope observation fences the
// publication and retires only this owned child through its existing
// capability.  There is no second sampler in S-APP and no fabricated zero
// RSS.  The loop must be started immediately after the owned child is
// admitted — before health waits, conversion work or dispatch — so the
// entire owned lifetime is guarded, and stop() reports an in-flight
// observation failure instead of dropping it.
export function startMemoryWatch({ auxiliary, reservation, child, assertCurrent }) {
  let stopped = false, inFlight = null, failResolve, failure = null, stopPromise;
  const outcome = new Promise((resolve) => { failResolve = resolve; });
  outcome.catch(() => {});
  const monitor = (async () => {
    while (!stopped) {
      try {
        if (!inFlight) {
          inFlight = (async () => {
            try {
              assertCurrent();
              const owned = await child.observeMemory();
              assertCurrent();
              return auxiliary.observe(reservation, { ownedRssBytes: owned.ownedRssBytes, ownedPeakBytes: owned.ownedPeakBytes, freeRamBytes: freemem() });
            } finally { inFlight = null; }
          })();
        }
        await inFlight;
      } catch (error) {
        // Verify the producer's end receipt even when stop races with this
        // sample. A normal end never wins the caller's work/failure race.
        if (error?.code === "MIRA_AUXILIARY_MEMORY_ENDED" && error.physicalSettlement === child.settled) {
          try { await child.settled; return; }
          catch (settlementError) { error = settlementError; }
        }
        if (!stopped) {
          try { child.retire(); } catch { /* already retired */ }
        }
        failure = error; failResolve(error);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  })();
  return Object.freeze({
    failure: outcome.then((error) => { if (error) throw error; }),
    stop: () => stopPromise ??= (async () => {
      stopped = true;
      if (inFlight) {
        try { await inFlight; } catch (error) {
          if (!(error?.code === "MIRA_AUXILIARY_MEMORY_ENDED" && error.physicalSettlement === child.settled)) failure ??= error;
        }
      }
      await monitor;
      failResolve(failure);
    })(),
  });
}
export const MAX_INPUT_BYTES = 16 * 1048576;
export const MAX_OUTPUT_BYTES = 4 * 1048576;
export const MAX_DURATION_MS = 120000;
const DEADLINE_MS = 30000;

// Bounded structural RIFF/WAVE PCM validator (no codec implementation).
// Input admission: exactly one fmt, at most one INFO LIST, one terminal data
// chunk, PCM16, 1-2 channels, 8000..192000 Hz, internally consistent
// (including the RIFF container's declared byte length), frame-aligned,
// nonempty, <=120s.
export function validateWavStructure(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 44 || bytes.byteLength > MAX_INPUT_BYTES) fail("MIRA_AUDIO_WAV_INVALID");
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buf.subarray(0, 4).toString() !== "RIFF" || buf.readUInt32LE(4) !== buf.length - 8 ||
      buf.subarray(8, 12).toString() !== "WAVE") fail("MIRA_AUDIO_WAV_INVALID");
  let offset = 12, format = null, data = null, list = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.subarray(offset, offset + 4).toString();
    const length = buf.readUInt32LE(offset + 4);
    offset += 8;
    if (data) fail("MIRA_AUDIO_WAV_INVALID"); // the data chunk is terminal
    if (length > buf.length - offset) fail("MIRA_AUDIO_WAV_INVALID");
    const value = buf.subarray(offset, offset + length);
    offset += length + (length & 1);
    if (offset > buf.length) fail("MIRA_AUDIO_WAV_INVALID");
    if (id === "fmt " && !format) format = value;
    else if (id === "LIST" && !list) {
      // The scoped FFmpeg emits exactly one INFO metadata chunk.
      list += 1;
      let sub = 4; // the value opens with the INFO form type, then subchunks
      if (value.length < 12 || value.subarray(0, 4).toString() !== "INFO") fail("MIRA_AUDIO_WAV_INVALID");
      while (sub + 8 <= value.length) {
        const subLength = value.readUInt32LE(sub + 4);
        sub += 8 + subLength + (subLength & 1);
        if (sub > value.length) fail("MIRA_AUDIO_WAV_INVALID");
      }
      if (sub !== value.length) fail("MIRA_AUDIO_WAV_INVALID");
    }
    else if (id === "data" && !data) data = value;
    else fail("MIRA_AUDIO_WAV_INVALID");
  }
  if (offset !== buf.length || !format || !data || format.length < 16) fail("MIRA_AUDIO_WAV_INVALID");
  const audioFormat = format.readUInt16LE(0), channels = format.readUInt16LE(2), sampleRate = format.readUInt32LE(4),
    byteRate = format.readUInt32LE(8), blockAlign = format.readUInt16LE(12), bits = format.readUInt16LE(14);
  if (audioFormat !== 1 || (channels !== 1 && channels !== 2) || sampleRate < 8000 || sampleRate > 192000 ||
      bits !== 16 || blockAlign !== channels * 2 || byteRate !== sampleRate * channels * 2) fail("MIRA_AUDIO_WAV_INVALID");
  if (!data.length || data.length % (channels * 2)) fail("MIRA_AUDIO_WAV_INVALID");
  const frames = data.length / (channels * 2);
  const durationMs = frames * 1000 / sampleRate;
  if (durationMs > MAX_DURATION_MS) fail("MIRA_AUDIO_WAV_INVALID");
  return Object.freeze({ sampleRate, channels, frames, durationMs,
    normalized: channels === 1 && sampleRate === 16000 });
}

export function inspectAudio(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > MAX_INPUT_BYTES) fail("MIRA_AUDIO_INPUT_INVALID");
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
    return Object.freeze({ kind: "wav", ...validateWavStructure(bytes) });
  }
  // Container/codec interpretation belongs to the selected FFmpeg. The
  // owned conversion bounds actual decoded duration, not optional metadata.
  return Object.freeze({ kind: "native", normalized: false });
}

// One bounded FFmpeg child with two real parent-directory holds and distinct
// close ownership: one output capability is transferred to U13 (its
// settlement releases it); a second same-directory identity-bound descriptor
// remains with the conversion reader until WAV verification finishes.  Both
// are opened no-follow and verified against the canonical scratch directory,
// and the output remains absent before launch (U13's own readiness check
// roots it in the transferred capability).  The caller owns the reservation
// and the job; the caller-retained transition is released exactly once after
// the admitted start/readiness check, and a failed native admission joins
// its actual U13 physical tail before that unwind.
export async function convertAudio({ bytes, kind, scratchRoot, startAuxiliary, ffmpegArtifact, assertIncarnation, signal, auxiliary, transition, reservation, job }) {
  if (!(bytes instanceof Uint8Array) || !["wav", "webm", "native", "m4a"].includes(kind) || typeof scratchRoot !== "string" ||
      !scratchRoot.startsWith("/") || !Object.isFrozen(ffmpegArtifact) || typeof startAuxiliary !== "function" ||
      typeof assertIncarnation !== "function" || !signal || !auxiliary || typeof auxiliary.releaseTransition !== "function" ||
      !job || typeof job.trackWriter !== "function") fail("MIRA_AUDIO_CONVERSION_INVALID");
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(Object.assign(new Error("MIRA_AUDIO_CONVERSION_DEADLINE"), { code: "MIRA_AUDIO_CONVERSION_DEADLINE" })), DEADLINE_MS);
  const linked = AbortSignal.any([signal, controller.signal]);
  const leaf = randomBytes(16).toString("hex");
  const dir = join(scratchRoot, leaf);
  const inputName = kind === "wav" ? "input.wav" : "input.media";
  const inputPath = join(dir, inputName);
  const outputPath = join(dir, "output.wav");
  let heldInput = null, outputDir = null, readerDir = null, child, outputRelease, readerRelease, transitionReleased = false, physical, result, watch;
  const cleanupDebts = [];
  const captureCleanup = (work) => (work ? work.catch((error) => { cleanupDebts.push(error); }) : Promise.resolve());
  try {
    await mkdir(dir, { recursive: false, mode: 0o700 });
    outputDir = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    readerDir = await open(join("/proc/self/fd", String(outputDir.fd)), constants.O_RDONLY | constants.O_DIRECTORY);
    const canonical = await realpath(dir);
    await writeFile(join("/proc/self/fd", String(outputDir.fd), inputName), bytes, { flag: "wx", mode: 0o600 });
    const assertCurrent = () => { assertIncarnation(); linked.throwIfAborted(); };
    heldInput = await holdNativeInput(Object.freeze({ id: leaf, path: inputPath, bytes: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex") }), { role: "input", signal: linked, assertCurrent });
    const [outFacts, readerFacts] = [await outputDir.stat(), await readerDir.stat()];
    if (!outFacts.isDirectory() || !readerFacts.isDirectory() || outFacts.dev !== readerFacts.dev || outFacts.ino !== readerFacts.ino ||
        (await realpath(join("/proc/self/fd", String(outputDir.fd)))) !== canonical ||
        (await realpath(join("/proc/self/fd", String(readerDir.fd)))) !== canonical) {
      fail("MIRA_AUDIO_CONVERSION_INVALID");
    }
    const transfer = () => { outputRelease ??= outputDir.close(); return outputRelease; };
    const output = Object.freeze({ role: "output", path: outputPath, handle: outputDir, assertCurrent, release: transfer });
    const tokens = Object.freeze(["-f", kind === "wav" || kind === "m4a" ? kind : "auto"]);
    const spec = Object.freeze({ class: "audio-conversion", verifiedArtifact: ffmpegArtifact,
      argvBasis: Object.freeze({ class: "audio-conversion", tokens,
        digest: createHash("sha256").update(JSON.stringify(tokens)).digest("hex") }),
      ownedFiles: Object.freeze([heldInput, output]) });
    // A failed native admission carries its actual U13 physical tail on the
    // error; start not returning a handle never decides that no child work
    // exists.  The single transition unwind lives in the outer catch.
    child = await startAuxiliary(spec, linked);
    // A rejected operation can still have a verified physical cleanup tail.
    // Retain that actual witness; semantic failure is reported separately.
    physical = child.settled.catch((error) => {
      if (error?.physicalSettlement instanceof Promise) return error.physicalSettlement;
      throw error;
    });
    // The actual native settlement is registered with the job and the
    // reservation at acquisition, so parent/job quiescence joins the FFmpeg
    // child and the retained descriptors before settlement is reported.
    job.trackWriter(physical);
    reservation.track(physical);
    // The qualified whole-child envelope is observed every 50 ms through the
    // full owned conversion lifetime (R5/AUX): the guard starts immediately
    // after the child is admitted, so loading and running are fenced, not
    // only the post-health window.
    watch = startMemoryWatch({ auxiliary, reservation, child, assertCurrent: () => { assertCurrent(); reservation.assertCurrent(); } });
    // The admitted start/readiness check passed: release the caller-owned
    // transition exactly once, then continue under the actual reservation.
    try { await auxiliary.releaseTransition(transition); transitionReleased = true; }
    catch (releaseError) {
      try { auxiliary.markCleanupDebt({ transition, reservation }, releaseError); } catch { /* first debt wins */ }
    }
    try {
      // The conversion work and the envelope observation race: a missing,
      // stale or over-envelope observation fences the conversion result.
      await Promise.race([child.settled, watch.failure]);
      try { child.retire(); } catch { /* already retired */ }
      await physical;
      await watch.stop();
      // An observation recorded during the retirement window vetoes the
      // settled result before the output is read.
      await watch.failure;
    } finally {
      try { child.retire(); } catch { /* already retired */ }
      await watch?.stop();
    }
    // The settled success closed the transferred capability; read and
    // validate the output through the still-held parent descriptor.
    const wav = await readFile(join("/proc/self/fd", String(readerDir.fd), "output.wav"));
    const structure = validateWavStructure(wav);
    if (!structure.normalized || wav.byteLength > MAX_OUTPUT_BYTES || structure.durationMs > MAX_DURATION_MS) fail("MIRA_AUDIO_OUTPUT_INVALID");
    result = Object.freeze({ wav, bytes: wav.byteLength, sha256: createHash("sha256").update(wav).digest("hex"), converted: true, physicalSettlement: physical });
  } catch (error) {
    const physicalSettlement = error?.physicalSettlement ?? physical;
    // A normal conversion releases against the complete actual conversion
    // lifecycle; carry that tail on the error so the reservation owner joins
    // it, and join it here before the transition unwinds.
    if (!error?.physicalSettlement && physicalSettlement) {
      try { Object.defineProperty(error, "physicalSettlement", { value: physicalSettlement }); } catch { /* frozen error: the join still owns it */ }
    }
    if (physicalSettlement) await physicalSettlement.catch(() => {});
    if (transition && !transitionReleased) {
      try { await auxiliary.releaseTransition(transition); }
      catch (releaseError) {
        try { auxiliary.markCleanupDebt({ transition, reservation }, releaseError); } catch { /* first debt wins */ }
      }
    }
    throw error;
  } finally {
    clearTimeout(deadline);
    // Parent cleanup closes its own reader handle and, once no child/writer
    // may still use it, removes only its exact owned scratch.  The
    // transferred capability's once-close is idempotent after U13 released
    // it during settlement.  A failed close of a parent-owned descriptor is
    // retained cleanup debt, never a clean settlement.
    await captureCleanup(heldInput?.release());
    readerRelease ??= readerDir?.close();
    outputRelease ??= outputDir?.close();
    await captureCleanup(readerRelease);
    await captureCleanup(outputRelease);
    await captureCleanup(rm(dir, { recursive: true, force: true }));
    if (cleanupDebts.length) {
      try { auxiliary.markCleanupDebt({ transition, reservation }, cleanupDebts[0]); } catch { /* first debt wins */ }
      try { job.markDebt(cleanupDebts[0]); } catch { /* retain first failure */ }
    }
  }
  if (cleanupDebts.length) {
    // Reached only on the success path: the admitted output was read and
    // validated, but a parent-owned descriptor or the exact scratch could
    // not be closed/removed — the success cannot be reported clean.
    throw Object.assign(new AggregateError(cleanupDebts, "MIRA_AUDIO_CONVERSION_CLEANUP_DEBT"), { code: "MIRA_AUDIO_CONVERSION_CLEANUP_DEBT" });
  }
  return result;
}
