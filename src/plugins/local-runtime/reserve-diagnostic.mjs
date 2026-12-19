// Only our own measurements can enter the bounded recovery journal. Never
// serialize a vendor error, file path, model name or device identifier.
const measurements = new WeakMap();

export function reserveFailure(current) {
  const error = new Error("LOCAL_MODEL_CONTEXT_UNAVAILABLE");
  try {
    const ram = current.budgets.ram;
    const free = current.ram.freeBytes;
    const required = Math.ceil(ram.reserve + ram.topologyAllowance);
    if (![free, required].every(n => Number.isSafeInteger(n) && n >= 0)) return error;
    const code = "POST_LOAD_LOW_RAM_HOST_" + free + "_MIN_" + required;
    measurements.set(error, code);
    process.stderr.write("MIRA_DIAGNOSTIC code=" + code + "\n");
  } catch { /* Recording must never change the load decision. */ }
  return error;
}

export function reserveDiagnostic(error) {
  try { return measurements.get(error) ?? measurements.get(error?.cause); }
  catch { return undefined; }
}
