import { createHash } from "node:crypto";
import { holdNativeInput } from "./native-inputs.mjs";
import { startMemoryWatch } from "./audio-conversion.mjs";

const fail = code => { throw Object.assign(new Error(code), { code }); };
const sha256 = value => createHash("sha256").update(value).digest("hex");

// One llama auxiliary class (image/asr only): actual held facts, the one
// current decoder plan, the caller-retained reservation, launch with the
// current fitted context, health-gated dispatch under the effect deadline
// and the 50ms observation, retire/join, and release through the actual
// physical tail.  The caller-owned transition is released exactly once after
// the admitted start/health/post-load checks; embedding and conversion use
// their whole-child resource allowance without a decoder fit.
export async function runLlamaClass(request, cpuOnly = false) {
  const { cls, binding, record, capabilities, job, effectSignal, dispatch, remaining } = request;
  let gpuStarting = false;
  const { modelArtifacts, startAuxiliary, llamaArtifact, auxiliary, assertIncarnation } = capabilities;
  const assertCurrent = () => { job.assertCurrent(); assertIncarnation(); job.signal.throwIfAborted(); };
  assertCurrent();
  if (!binding || Object.keys(binding).sort().join(",") !== "kind,modelAssetId,projectorAssetId" || binding.kind !== "local") fail("MIRA_MEDIA_QUALIFICATION_MISSING");
  let reservation, model, projector, child, physical, watch, transition, transitionReleased = false, transitionFailed = false;
  try {
    // Actual facts and held model/projector inputs with provision:false, then
    // the single same-owner transition.  The exact acquired capability stays
    // in the outer variable so every terminal path can unwind it.
    const modelFacts = await modelArtifacts.acquire(binding.modelAssetId, { provision: false, signal: effectSignal });
    assertCurrent(); effectSignal.throwIfAborted();
    const projectorFacts = await modelArtifacts.acquire(binding.projectorAssetId, { provision: false, signal: effectSignal });
    assertCurrent(); effectSignal.throwIfAborted();
    transition = auxiliary.acquireTransition({ class: cls, expectedEpoch: auxiliary.readEpoch() }, effectSignal);
    model = await holdNativeInput(modelFacts, { role: "model", signal: effectSignal, assertCurrent: () => { assertCurrent(); reservation?.assertCurrent(); } });
    projector = await holdNativeInput(projectorFacts, { role: "projector", signal: effectSignal, assertCurrent: () => { assertCurrent(); reservation?.assertCurrent(); } });
    assertCurrent();
    // The decoder fit seam only accepts a record parsed by the facade's own
    // parser; the identical content is re-derived deterministically through
    // that parser so the admitted instance is the facade's own.
    const placement = cls === "image" && !cpuOnly ? await auxiliary.imagePlacement?.(transition, effectSignal) : null;
    const registered = !placement && record?.status === "qualified" ? auxiliary.parseQualification(new TextEncoder().encode(JSON.stringify(record))) : null;
    // The current decoder plan: one AUTO (plus one capped EXACT only when
    // needed) then one MEASURE through the real fit helpers; Unow follows
    // the actual measured Vnow, never a stored bound.
    const plan = registered
      ? await auxiliary.prepareDecoder({ transition, modelArtifact: modelFacts, projectorArtifact: projectorFacts, qualification: registered }, effectSignal)
      : await auxiliary.prepareRuntimeDecoder({ transition, modelArtifact: modelFacts, projectorArtifact: projectorFacts }, effectSignal);
    assertCurrent();
    try {
      reservation = await auxiliary.reserve({ transition, owner: "mirabile", class: cls,
        upperHostBytes: plan.upperHostBytes, executionClassDigest: placement ? sha256(JSON.stringify([plan.executionClassDigest, placement.devices, placement.margin])) : plan.executionClassDigest,
        retainTransition: true }, effectSignal);
    } catch (error) { throw Object.assign(new Error("MIRA_MEDIA_RESOURCE_UNAVAILABLE"), { code: "MIRA_MEDIA_RESOURCE_UNAVAILABLE", cause: error }); }
    assertCurrent(); reservation.assertCurrent();
    // The exact minimal U13 spec bound to the current fitted context.
    const tokens = Object.freeze(["--ctx-size", String(plan.context),
      ...(placement ? ["--device", placement.devices, "--fit-target", placement.margin] : [])]);
    const spec = Object.freeze({ class: cls, verifiedArtifact: llamaArtifact,
      argvBasis: Object.freeze({ class: cls, tokens, digest: sha256(JSON.stringify(tokens)) }),
      ownedFiles: Object.freeze([model, projector]) });
    gpuStarting = Boolean(placement);
    child = await startAuxiliary(spec, effectSignal);
    // A rejected operation can still have a verified physical cleanup tail.
    // Retain that actual witness; semantic failure is reported separately.
    physical = child.settled.catch((error) => {
      if (error?.physicalSettlement instanceof Promise) return error.physicalSettlement;
      throw error;
    });
    // The actual child settlement is registered in the job and the
    // reservation at acquisition, and the envelope observation starts
    // immediately after the owned child is admitted — before the health
    // wait — so loading, running and retirement are all guarded (R5/AUX).
    job.trackWriter(physical);
    reservation.track(physical);
    watch = startMemoryWatch({ auxiliary, reservation, child, assertCurrent: () => { assertCurrent(); reservation.assertCurrent(); } });
    const health = await Promise.race([child.health, watch.failure]);
    assertCurrent(); reservation.assertCurrent();
    if (placement) {
      const after = await auxiliary.imagePlacement(transition, effectSignal);
      if (!placement.devices.split(",").every(name => after?.devices.split(",").includes(name))) fail("MIRA_IMAGE_GPU_HEADROOM");
    }
    gpuStarting = false;
    // The admitted start/health/post-load checks passed: release the
    // caller-owned transition exactly once and continue under the actual
    // reservation.  A failed release is retained cleanup debt, never
    // retried, and it fences new effect admission: stop before the dispatch
    // starts.
    try { await auxiliary.releaseTransition(transition); transitionReleased = true; }
    catch (releaseError) {
      transitionFailed = true;
      try { auxiliary.markCleanupDebt({ transition, reservation: null }, releaseError); } catch { /* first debt wins */ }
      job.markDebt(releaseError);
      throw releaseError;
    }
    const dispatchWork = dispatch(health, child, reservation, remaining);
    dispatchWork.catch(() => {});
    // The in-flight request is joined as real work, not merely raced.
    job.trackWriter(dispatchWork);
    const result = await Promise.race([dispatchWork, watch.failure]);
    // Join every active observation before intentionally revoking the
    // operational child capability. Capacity remains held through the
    // native retirement receipt; no post-retire RSS is fabricated.
    await watch.stop();
    await watch.failure;
    try { child.retire(); } catch { /* already retired */ }
    await child.settled;
    await physical;
    try { await auxiliary.releaseAfterSettlement(reservation, physical); }
    catch (cause) { job.markDebt(cause); }
    return result;
  } catch (error) {
    let cleanup;
    try {
      await watch?.stop();
      if (child) {
        // After native ownership transfer, first request retirement through
        // the same owned U13 handle and join its actual physical tail before
        // releasing capacity and the transition.
        try { child.retire(); } catch { /* already retired */ }
        await physical?.catch(() => {});
      }
      await watch?.stop();
      if (reservation) {
        // R5 separates the reporting failure from the physical cleanup
        // proof: a rejection carrying its own physicalSettlement witness
        // releases capacity against that actual physical tail — not against
        // the (rejected) reporting settlement promise.  An ordinary
        // failed-but-physically-clean operation stays clean.
        const tail = error?.physicalSettlement ?? physical ?? Promise.resolve();
        await auxiliary.releaseAfterSettlement(reservation, tail);
      }
      if (transition && !transitionReleased && !transitionFailed) {
        const physicalSettlement = error?.physicalSettlement;
        if (physicalSettlement) await physicalSettlement.catch(() => {});
        await auxiliary.releaseTransition(transition);
      }
    } catch (cause) {
      cleanup = cause;
      try { auxiliary.markCleanupDebt({ transition: null, reservation }, cause); } catch { /* first debt wins */ }
      job.markDebt(cause);
    }
    // A failed close of an owned model/projector descriptor is retained
    // cleanup debt, never discarded into a clean failure report.
    let inputDebt = null;
    await model?.release().catch((releaseError) => { inputDebt ??= releaseError; });
    await projector?.release().catch((releaseError) => { inputDebt ??= releaseError; });
    if (inputDebt) {
      try { auxiliary.markCleanupDebt({ transition: null, reservation }, inputDebt); } catch { /* first debt wins */ }
      try { job.markDebt(inputDebt); } catch { /* retain first failure */ }
      cleanup ??= inputDebt;
    }
    if (cleanup) throw new AggregateError([error, cleanup], "MIRA_MEDIA_CLEANUP_DEBT");
    if (gpuStarting && ["MIRA_IMAGE_GPU_HEADROOM", "MIRA_AUXILIARY_UNAVAILABLE", "MIRA_AUXILIARY_HEALTH_INVALID",
      "MIRA_AUXILIARY_PORT_INVALID"].includes(error.code ?? error.message)) {
      assertCurrent(); effectSignal.throwIfAborted();
      return runLlamaClass(request, true);
    }
    throw error;
  }
}
