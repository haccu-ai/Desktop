import { hostReserveBytes } from "./context-environment.mjs";

// A helper in a bounded guest consumes BOTH its own pool and the host's.
// The full host reserve still applies. Don't require a second copy of the
// host OS reserve in the guest, or use it as a helper's working set.
const guestHeadroom = 512 * 1024 ** 2;
const bytes = n => Number.isSafeInteger(n) && n >= 0;
export function auxiliaryMemory(guestFree, guestTotal, host) {
  const totalRamBytes = host ? host.totalBytes : guestTotal;
  const freeRamBytes = host ? host.freeBytes : guestFree;
  if (!bytes(totalRamBytes) || !totalRamBytes || !bytes(freeRamBytes) || freeRamBytes > totalRamBytes ||
      !bytes(guestFree) || !bytes(guestTotal) || !guestTotal || guestFree > guestTotal)
    throw Error("MIRA_AUXILIARY_RESOURCE_UNAVAILABLE");
  const reserve = Math.ceil(hostReserveBytes(totalRamBytes));
  const sample = {totalRamBytes, freeRamBytes, hostReserveBytes:reserve};
  if (!host) return sample;
  return {...sample, guestBudgetBytes:guestFree-guestHeadroom, runtimeAllowanceBytes:guestHeadroom};
}

export function availableAuxiliaryBytes(sample) {
  const host = sample.freeRamBytes - sample.hostReserveBytes - sample.topologyAllowanceBytes;
  return Math.min(host, sample.guestBudgetBytes ?? host) - sample.outstandingUpperBytes;
}

// An unmeasured encoder's provisional ceiling isn't a measured minimum.
// Retain the existing guest-sized floor and the full independent OS reserve.
export function encoderAllowance(ceiling, available) {
  return Math.min(ceiling, Math.max(guestHeadroom, available));
}
