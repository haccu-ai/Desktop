import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { createNativeProtocol } from "./app-native-protocol.mjs";

export const onceClose = (child) =>
  new Promise((resolveClose) => child.once("close", resolveClose));

export const closeControlInput = (child) => {
  const input = child?.stdin;
  if (!input?.writable) return;
  input.once("error", () => {});
  try {
    input.write("STOP\n");
  } catch {}
  try {
    input.end();
  } catch {}
};

export async function runCycleAChild({
  command,
  args,
  timeout,
  signal,
  parentSignal,
  successExitCodes = [0],
  context,
  rawStdout = false,
  includeExitCode = false,
  errorPrefix = "PHASE3_CYCLE_A_HELPER",
  registerChild,
  settleChild,
} = {}) {
  if (signal?.aborted || parentSignal?.aborted) throw new Error(`${errorPrefix}_ABORTED`);
  let child;
  try {
    child = spawn(command, args, {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      ...context,
    });
  } catch {
    throw new Error(`${errorPrefix}_SPAWN_FAILED`);
  }
  const record = { child, closed: onceClose(child) };
  registerChild(record);
  const stdoutChunks = [];
  const stderrChunks = [];
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let spawnError;
  let timedOut = false;
  const abort = () => {
    if (child.exitCode === null) child.kill("SIGKILL");
  };
  const timer = setTimeout(() => {
    timedOut = true;
    abort();
  }, timeout);
  signal?.addEventListener("abort", abort, { once: true });
  parentSignal?.addEventListener("abort", abort, { once: true });
  child.stdout?.on("data", (chunk) => {
    stdoutBytes += chunk.length;
    if (stdoutBytes > 262144) abort();
    else stdoutChunks.push(Buffer.from(chunk));
  });
  child.stderr?.on("data", (chunk) => {
    stderrBytes += chunk.length;
    if (stderrBytes > 262144) abort();
    else stderrChunks.push(Buffer.from(chunk));
  });
  child.once("error", (error) => {
    spawnError = error;
  });
  if (signal?.aborted || parentSignal?.aborted) abort();
  try {
    await record.closed;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    parentSignal?.removeEventListener("abort", abort);
    settleChild(record);
  }
  if (spawnError) throw new Error(`${errorPrefix}_SPAWN_FAILED`);
  if (signal?.aborted || parentSignal?.aborted) throw new Error(`${errorPrefix}_ABORTED`);
  if (
    timedOut ||
    stdoutBytes > 262144 ||
    stderrBytes > 262144 ||
    !successExitCodes.includes(child.exitCode)
  )
    throw new Error(`${errorPrefix}_FAILED`);
  const stdout = Buffer.concat(stdoutChunks);
  return {
    stdout: rawStdout ? stdout : stdout.toString("utf8"),
    stderr: Buffer.concat(stderrChunks).toString("utf8"),
    ...(includeExitCode ? { exitCode: child.exitCode } : {}),
  };
}

export function runWindowsNativeChild({
  supervisor,
  parentSignal,
  registerChild,
  settleChild,
  reportChildDebt,
  mode,
  encodedCommand,
  operationId,
  signal,
  timeoutMs,
  sessionLifetime = false,
} = {}) {
  if (
    (sessionLifetime && (mode !== "ui" || !(parentSignal instanceof AbortSignal))) ||
    !["ui", "desktop"].includes(mode) ||
    typeof encodedCommand !== "string" ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(encodedCommand) ||
    encodedCommand.length > 24576 ||
    !/^[0-9a-f-]{36}$/.test(operationId) ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 600000 ||
    !isAbsolute(supervisor || "")
  )
    throw new Error("MIRA_NATIVE_DIALOG_INVALID");
  if (signal?.aborted || parentSignal.aborted) throw new Error("MIRA_NATIVE_DIALOG_ABORTED");
  const childEvent = mode === "ui" ? "ui_child" : "desktop_child",
    completeEvent = mode === "ui" ? "ui_complete" : "desktop_complete";
  let child;
  try {
    child = spawn(
      supervisor,
      [mode === "ui" ? "--ui-powershell" : "--desktop-powershell", encodedCommand],
      { shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
    );
  } catch {
    throw new Error("MIRA_NATIVE_DIALOG_SPAWN_FAILED");
  }
  let settlePhysical, resolveOutcome, rejectOutcome, reportDebt;
  const physicalSettlement = new Promise((resolveSettlement) => {
    settlePhysical = resolveSettlement;
  });
  const outcome = new Promise((resolveOutcomeValue, rejectOutcomeValue) => {
    resolveOutcome = resolveOutcomeValue;
    rejectOutcome = rejectOutcomeValue;
  });
  const reported = new Promise((resolveReport) => {
    reportDebt = resolveReport;
  });
  const record = {
    child,
    closed: physicalSettlement,
    physicalSettlement,
    reported,
    reportDebt,
    proxyClose: onceClose(child),
  };
  registerChild(record);
  const stdout = [],
    stderr = [];
  let outBytes = 0, errBytes = 0, spawnError, timedOut = false, stopSent = false;
  let protocol = createNativeProtocol(mode), protocolError, hasReported = false, cleanupTimer;
  const report = (error) => {
    if (hasReported) return;
    hasReported = true;
    Object.defineProperty(error, "physicalSettlement", { value: physicalSettlement });
    reportChildDebt(record, error);
    rejectOutcome(error);
  };
  const unproved = () => new Error("MIRA_NATIVE_DIALOG_CLEANUP_UNPROVED");
  const deadline = (error) => {
    cleanupTimer ??= setTimeout(() => report(error), 15000);
  };
  const stop = () => {
    if (stopSent) return;
    stopSent = true;
    closeControlInput(child);
  };
  const timer = sessionLifetime ? undefined : setTimeout(() => {
    timedOut = true;
    stop();
    deadline(
      new Error(mode === "ui" ? "MIRA_NATIVE_DIALOG_TIMEOUT" : "MIRA_DESKTOP_HANDOFF_UNCERTAIN"),
    );
  }, timeoutMs);
  const onAbort = () => {
    stop();
    deadline(
      new Error(mode === "ui" ? "MIRA_NATIVE_DIALOG_ABORTED" : "MIRA_DESKTOP_HANDOFF_UNCERTAIN"),
    );
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  parentSignal.addEventListener("abort", onAbort, { once: true });
  child.stdout.on("data", (chunk) => {
    outBytes += chunk.length;
    if (outBytes > 262144) {
      stop();
      report(unproved());
    }
    else {
      try {
        protocol.feed(chunk);
        stdout.push(Buffer.from(chunk));
      } catch (error) {
        protocolError = error;
        stop();
        report(unproved());
      }
    }
  });
  child.stderr.on("data", (chunk) => {
    errBytes += chunk.length;
    if (errBytes > 262144) {
      stop();
      report(unproved());
    }
    else stderr.push(Buffer.from(chunk));
  });
  child.once("error", (error) => {
    spawnError = error;
    report(unproved());
  });
  record.proxyClose.then(() => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    parentSignal.removeEventListener("abort", onAbort);
    let protocols;
    try {
      protocols = protocol.finish();
    } catch {
      report(unproved());
      return;
    }
    const { child: childRecord, completion } = protocols;
    if (
      spawnError ||
      protocolError ||
      outBytes > 262144 ||
      errBytes > 262144 ||
      child.exitCode !== 0 ||
      child.signalCode !== null ||
      !completion ||
      !childRecord ||
      !completion.jobEmpty
    ) {
      report(unproved());
      return;
    }
    clearTimeout(cleanupTimer);
    settleChild(record);
    settlePhysical();
    if (timedOut || signal?.aborted || parentSignal.aborted) {
      const code =
        mode === "ui"
          ? timedOut
            ? "MIRA_NATIVE_DIALOG_TIMEOUT"
            : "MIRA_NATIVE_DIALOG_ABORTED"
          : "MIRA_DESKTOP_HANDOFF_UNCERTAIN";
      rejectOutcome(Object.assign(new Error(code), mode === "desktop" ? { dispatched: true } : {}));
      return;
    }
    if (completion.stopped || completion.payloadExitCode !== 0) {
      const code =
        mode === "ui"
          ? completion.stopped
            ? "MIRA_NATIVE_DIALOG_ABORTED"
            : "MIRA_NATIVE_DIALOG_FAILED"
          : completion.stopped
            ? "MIRA_DESKTOP_HANDOFF_UNCERTAIN"
            : "MIRA_DESKTOP_HANDOFF_FAILED";
      rejectOutcome(Object.assign(new Error(code), mode === "desktop" ? { dispatched: true } : {}));
      return;
    }
    resolveOutcome(Buffer.concat(stderr));
  });
  return outcome;
}

const closeDone = (resolveClose, reject) => (error) =>
  error ? reject(error) : resolveClose();
export const closeServer = (server) => new Promise((resolveClose, reject) =>
  server.close(closeDone(resolveClose, reject)));
