// The acceleration row is a pure projection of the real MIRAGE snapshot
// shape: desired records plus the committed local execution capture.
export const accelerationProjection = (accel, primary) => {
  if (primary?.kind === "hosted") accel = { records: [], applied: null, managedByProvider: true };
  else if (!primary || (primary.kind === "local" && primary.modelId !== accel?.applied?.candidate?.routerId)) accel = { records: [], applied: null };
  const applied = accel && typeof accel === "object" ? accel.applied ?? null : null;
  const targetKey = applied && typeof applied.targetKey === "string" ? applied.targetKey : null;
  const record = targetKey && accel && Array.isArray(accel.records)
    ? accel.records.find((item) => item?.targetKey === targetKey) ?? null : null;
  const requestedEnabled = record ? record.desired.enabled === true : Boolean(targetKey);
  const appliedEnabled = applied?.execution?.intentReceipt?.owner === "mirage" &&
    applied?.execution?.acceleration?.mechanism === "ngram-simple";
  const disposition = record?.lastDisposition ?? null;
  let state;
  if (accel?.managedByProvider === true) state = "provider_managed";
  else if (accel?.unavailable === true) state = "unavailable";
  else if (!targetKey) state = "unconfigured";
  else if (disposition?.status === "pending" && applied !== null && applied.idle === false) state = "applying";
  else if (disposition?.status === "pending") state = "pending";
  else if (appliedEnabled) state = "automatic_requested";
  else if (disposition?.status === "fallback" || disposition?.status === "unavailable") state = "failed";
  else if (requestedEnabled) state = record?.lastDisposition?.failedRevision != null ? "target_only_fallback" : "pending";
  else state = "disabled";
  return Object.freeze({ targetKey,
    selectionDigest: applied?.selectionDigest ?? null,
    generation: Number.isSafeInteger(applied?.generation) && applied.generation >= 0 ? applied.generation : null,
    revision: Number.isSafeInteger(record?.revision) && record.revision >= 0 ? record.revision : 0,
    requestedEnabled, appliedEnabled, state,
    reason: state === "unconfigured" || state === "target_only_fallback" || state === "unavailable" ? "target_unsupported"
      : state === "failed" ? "operation_failed" : null });
};
