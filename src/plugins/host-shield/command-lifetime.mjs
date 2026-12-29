import { createBwrapStatusParser } from "./bwrap-status.mjs";

// AppProcess invokes synchronously immediately after spawn, before yielding.
// signalOwnedGroup is a capability; this module never stores/kills a numeric PID.
export function observeBwrapCommand({ child, statusFd, lifeFd, signal, timeoutMs = 30000, onOutput,
  signalOwnedGroup, timers = { setTimeout, clearTimeout } }) {
  if (!child || typeof child.on !== "function" || typeof signalOwnedGroup !== "function" ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000 ||
      !Number.isSafeInteger(statusFd) || !Number.isSafeInteger(lifeFd) || statusFd < 3 || lifeFd !== statusFd + 1) throw new Error("HOST_COMMAND_LIFETIME_INVALID");
  const streams = { stdout: child.stdout, stderr: child.stderr, status: child.stdio?.[statusFd], life: child.stdio?.[lifeFd] };
  if (Object.values(streams).some(stream => !stream || typeof stream.on !== "function" || typeof stream.resume !== "function")) throw new Error("HOST_COMMAND_LIFETIME_CHANNEL_MISSING");
  const parser = createBwrapStatusParser(), listeners = [];
  const readers = Object.fromEntries(Object.keys(streams).map(name => [name, { ended: false, closed: false, error: false }]));
  const output = { stdout: [], stderr: [] };
  let outputBytes = 0, capturedBytes = 0, statusBad = false, accepted = false, monitorExited = false, monitorClosed = false;
  let monitorCode = null, monitorSignal = null, spawnError = null, firstError = null, cancellation = false;
  let termSent = false, killTimer, debtTimer, timeoutTimer, terminal = false, reported = false;
  let resolveResult, resolveSettlement;
  const result = new Promise(resolve => { resolveResult = resolve; });
  const settlement = new Promise(resolve => { resolveSettlement = resolve; });
  function on(emitter, event, fn) { emitter.on(event, fn); listeners.push([emitter, event, fn]); }
  function remember(code) { firstError ??= code; }
  function receipt(outcome, effectSettled) {
    const status = parser.snapshot();
    return Object.freeze({ outcome, effectSettled, errorCode: firstError, commandExitCode: status.exitCode,
      monitorExitCode: monitorCode, monitorSignal, childPidReceiptOnly: status.childPid,
      stdout: Buffer.concat(output.stdout).toString("utf8"), stderr: Buffer.concat(output.stderr).toString("utf8"),
      outputBytes, outputTruncated: outputBytes > 2097152, dispatched: accepted });
  }
  function report(value) { if (!reported) { reported = true; resolveResult(value); } }
  function startRetirementClock() {
    if (debtTimer !== undefined || terminal) return;
    debtTimer = timers.setTimeout(() => {
      if (terminal) return;
      const value = receipt("cleanup_debt", false);
      report(Object.freeze({ ...value, errorCode: "HOST_COMMAND_CLEANUP_DEBT", operationErrorCode: firstError }));
      // Keep observers/resources: settlement is intentionally still unresolved.
    }, 5000);
  }
  function stillOwnedMonitor() { return accepted && !monitorExited && !monitorClosed && child.exitCode === null && child.signalCode === null; }
  function terminate() {
    if (termSent || !stillOwnedMonitor()) return;
    termSent = true;
    try { signalOwnedGroup("SIGTERM"); } catch { remember("HOST_COMMAND_SIGNAL_FAILED"); }
    killTimer = timers.setTimeout(() => {
      if (!stillOwnedMonitor()) return;
      try { signalOwnedGroup("SIGKILL"); } catch { remember("HOST_COMMAND_SIGNAL_FAILED"); }
    }, 250);
  }
  function cancel(code = "HOST_COMMAND_CANCELLED") {
    if (terminal) return;
    cancellation = true; remember(code); startRetirementClock(); terminate(); check();
  }
  function cleanupObservers() {
    for (const [emitter, event, fn] of listeners) emitter.off(event, fn);
    signal?.removeEventListener("abort", abort);
    for (const timer of [timeoutTimer, killTimer, debtTimer]) if (timer !== undefined) timers.clearTimeout(timer);
  }
  function check() {
    if (terminal) return;
    const allReadersSettled = Object.values(readers).every(reader => reader.closed);
    const noDispatch = !accepted && spawnError === "ENOENT" && child.pid === undefined;
    if (noDispatch && monitorClosed && allReadersSettled) {
      remember("HOST_COMMAND_SPAWN_FAILED"); terminal = true; cleanupObservers();
      const value = receipt("spawn_failed", true); report(value); resolveSettlement(value); return;
    }
    if (!accepted || !monitorClosed || !allReadersSettled || !readers.life.ended || readers.life.error) return;
    if (!cancellation) {
      const status = parser.snapshot();
      if (!status.childPid) remember("HOST_COMMAND_SETUP_FAILED");
      else if (statusBad || readers.status.error || status.exitCode === null || monitorSignal !== null || monitorCode !== status.exitCode) remember("HOST_COMMAND_STATUS_INVALID");
      else if (status.exitCode !== 0) remember("HOST_COMMAND_FAILED");
    }
    terminal = true; cleanupObservers();
    const value = receipt(cancellation ? "cancelled" : firstError ? "failed" : "completed", true);
    report(value); resolveSettlement(value);
  }
  const abort = () => cancel("HOST_COMMAND_CANCELLED");
  for (const [name, stream] of Object.entries(streams)) {
    on(stream, "data", chunk => {
      if (name === "stdout" || name === "stderr") {
        outputBytes = Math.min(Number.MAX_SAFE_INTEGER, outputBytes + chunk.length);
        const keep = Math.min(chunk.length, 2097152 - capturedBytes);
        if (keep > 0) { output[name].push(Buffer.from(chunk.subarray(0, keep))); capturedBytes += keep; }
        // Presentation has no ownership of the captured receipt or the child.
        if (keep && onOutput && !reported && !terminal && !cancellation && !signal?.aborted) {
          try { onOutput(name, Buffer.from(chunk.subarray(0, keep))); } catch { /* optional */ }
        }
        if (outputBytes > 2097152) cancel("HOST_COMMAND_OUTPUT_LIMIT");
      } else if (name === "life") {
        if (chunk.length) cancel("HOST_COMMAND_LIFETIME_PROTOCOL_INVALID");
      } else if (!statusBad) {
        try { parser.push(chunk); } catch { statusBad = true; cancel("HOST_COMMAND_STATUS_INVALID"); }
      }
    });
    on(stream, "end", () => {
      readers[name].ended = true;
      if (name === "status" && !statusBad) try { parser.end(); } catch { statusBad = true; cancel("HOST_COMMAND_STATUS_INVALID"); }
      check();
    });
    on(stream, "error", () => { readers[name].error = true; cancel(name === "life" ? "HOST_COMMAND_LIFETIME_CHANNEL_ERROR" : "HOST_COMMAND_CHANNEL_ERROR"); });
    on(stream, "close", () => {
      readers[name].closed = true;
      if (!readers[name].ended) {
        if (name === "life") readers[name].error = true;
        cancel(name === "life" ? "HOST_COMMAND_LIFETIME_EOF_MISSING" : "HOST_COMMAND_CHANNEL_CLOSED");
      }
      check();
    });
  }
  on(child, "spawn", () => { accepted = true; if (cancellation) terminate(); });
  on(child, "error", error => { spawnError ??= error.code; remember(accepted ? "HOST_COMMAND_PROCESS_ERROR" : "HOST_COMMAND_SPAWN_FAILED"); startRetirementClock(); if (accepted) cancel("HOST_COMMAND_PROCESS_ERROR"); check(); });
  on(child, "exit", (code, exitSignal) => { monitorExited = true; monitorCode = code; monitorSignal = exitSignal; startRetirementClock(); check(); });
  on(child, "close", (code, exitSignal) => { monitorClosed = true; monitorExited = true; monitorCode = code; monitorSignal = exitSignal; startRetirementClock(); check(); });
  signal?.addEventListener("abort", abort, { once: true });
  timeoutTimer = timers.setTimeout(() => cancel("HOST_COMMAND_TIMEOUT"), timeoutMs);
  for (const stream of Object.values(streams)) stream.resume();
  if (signal?.aborted) abort();
  return Object.freeze({ result, settlement, cancel });
}
