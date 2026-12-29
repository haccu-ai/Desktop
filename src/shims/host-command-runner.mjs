import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";

const error = (code) => Object.assign(new Error(code), { code });
const deferred = () => { let resolve; const promise = new Promise((yes) => { resolve = yes; }); return { promise, resolve }; };
const failureReceipt = (code, dispatched, settled = true) => Object.freeze({ outcome: settled ? "spawn_failed" : "cleanup_debt",
  errorCode: settled ? code : "HOST_COMMAND_CLEANUP_DEBT", operationErrorCode: code,
  dispatched, effectSettled: settled, stdout: "", stderr: "", outputBytes: 0, outputTruncated: false,
  commandExitCode: null, monitorExitCode: null, monitorSignal: null, childPidReceiptOnly: null });

// Private S-APP mechanism; neither this module nor AppProcess exports a generic spawn method.
// nodeOps is a deterministic test seam. AppProcess never accepts it from callers.
export function createHostCommandRunner({ capabilities, parentSignal,
  nodeOps = { spawn, kill: (pid, signal) => process.kill(pid, signal), setTimeout, clearTimeout } }) {
  if (!capabilities || ["consumeLaunch", "observeBwrapCommand", "bwrapLifetimeLayout"].some((key) => typeof capabilities[key] !== "function")) throw error("HOST_COMMAND_CAPABILITY_INVALID");
  const records = new Set();
  let retiring = false;
  function run(ticket, { signal } = {}) {
    if (retiring || parentSignal?.aborted || signal?.aborted) throw error("HOST_COMMAND_CANCELLED");
    // Domain owner authenticates/mints/consumes this exact single-use capability, not request JSON.
    const admitted = capabilities.consumeLaunch(ticket);
    const launch = Object.freeze({ ...admitted,
      argv: Array.isArray(admitted?.argv) ? Object.freeze([...admitted.argv]) : admitted?.argv,
      env: admitted?.env && typeof admitted.env === "object" ? Object.freeze({ ...admitted.env }) : admitted?.env,
      includedHandles: Array.isArray(admitted?.includedHandles) ? Object.freeze([...admitted.includedHandles]) : admitted?.includedHandles });
    const result = deferred(), settlement = deferred(), controller = new AbortController();
    const combined = AbortSignal.any([controller.signal, ...(parentSignal ? [parentSignal] : []), ...(signal ? [signal] : [])]);
    const record = { launch, result, settlement, controller, child: null, accepted: false, exited: false,
      pid: null, observer: null, reported: false, handlesClosed: null, fallbackKill: null, cleanupTimer: null, cleanupExpired: false, physicalReceipt: null, removed: false };
    records.add(record); // Track before preparation, spawn or any await.
    function report(receipt) { if (record.reported) return false; record.reported = true; result.resolve(receipt); return true; }
    function debt(code, prior) {
      const receipt = Object.freeze({ ...(prior ?? failureReceipt(code, record.accepted || Number.isSafeInteger(record.child?.pid), false)),
        outcome: "cleanup_debt", effectSettled: false, errorCode: "HOST_COMMAND_CLEANUP_DEBT",
        operationErrorCode: prior?.operationErrorCode ?? prior?.errorCode ?? code, cleanupErrorCode: code });
      if (!report(receipt)) return;
      try { launch.onDebt(receipt); } catch { /* Hold the original record even if its projection fails. */ }
    }
    function startCleanupClock() {
      if (record.cleanupTimer !== null || record.removed) return;
      record.cleanupTimer = nodeOps.setTimeout(() => {
        record.cleanupExpired = true;
        // Observer owns missing physical evidence; this timer covers parent cleanup only.
        if (!record.removed && (record.physicalReceipt || !record.child)) debt("HOST_COMMAND_PARENT_CLEANUP_PENDING", record.physicalReceipt);
      }, 5000);
    }
    const onAbort = () => startCleanupClock();
    combined.addEventListener("abort", onAbort, { once: true });
    function signalOwnedGroup(signame) {
      if (signame === "SIGTERM") startCleanupClock();
      const child = record.child;
      if (!["SIGTERM", "SIGKILL"].includes(signame) || !records.has(record) || record.removed ||
        !record.accepted || record.exited || !child || !Number.isSafeInteger(record.pid) || record.pid < 1 || child.pid !== record.pid ||
        child.exitCode !== null || child.signalCode !== null) return false;
      nodeOps.kill(-record.pid, signame);
      return true;
    }
    function closeHandles() {
      if (!record.handlesClosed) record.handlesClosed = Promise.allSettled(launch.includedHandles.map((handle) => Promise.resolve().then(() => handle.close()))).then((values) => {
        if (values.some((value) => value.status === "rejected")) throw error("HOST_COMMAND_HANDLE_CLEANUP_FAILED");
      });
      record.handlesClosed.catch(() => {});
      return record.handlesClosed;
    }
    async function finish(receipt) {
      record.physicalReceipt = receipt;
      startCleanupClock();
      if (record.cleanupExpired) debt("HOST_COMMAND_PARENT_CLEANUP_PENDING", receipt);
      try {
        await closeHandles();
        // Release only the captured lease after physical settlement AND parent descriptor cleanup.
        await launch.release(receipt);
        record.removed = true; records.delete(record);
        if (record.fallbackKill !== null) nodeOps.clearTimeout(record.fallbackKill);
        if (record.cleanupTimer !== null) nodeOps.clearTimeout(record.cleanupTimer);
        combined.removeEventListener("abort", onAbort);
        report(receipt); settlement.resolve(receipt);
      } catch { debt("HOST_COMMAND_HANDLE_OR_LEASE_CLEANUP_FAILED", receipt); }
    }
    function setupDebt() {
      // Missing/failed observer is never replaced by monitor-close-as-lifetime evidence.
      debt("HOST_COMMAND_OBSERVER_SETUP_FAILED");
      try { signalOwnedGroup("SIGTERM"); } catch { /* Already classified as cleanup debt. */ }
      if (record.fallbackKill === null) record.fallbackKill = nodeOps.setTimeout(() => {
        try { signalOwnedGroup("SIGKILL"); } catch { /* Original debt stays held. */ }
      }, 250);
    }
    async function prepare() {
      try {
        if (launch?.operationClass !== "host_run" || !isAbsolute(launch.executable ?? "") || !isAbsolute(launch.cwd ?? "") ||
          !Array.isArray(launch.argv) || !launch.argv.every((arg) => typeof arg === "string" && !arg.includes("\0")) ||
          !launch.env || Object.getPrototypeOf(launch.env) !== Object.prototype ||
          !Object.entries(launch.env).every(([key, value]) => key.length && !key.includes("=") && !key.includes("\0") && typeof value === "string" && !value.includes("\0")) ||
          !Array.isArray(launch.includedHandles) || !launch.includedHandles.every((handle) => typeof handle?.close === "function") ||
          !["revalidate", "assertCurrent", "release", "onDebt"].every((key) => typeof launch[key] === "function") ||
          !Number.isInteger(launch.timeoutMs) || launch.timeoutMs < 1 || launch.timeoutMs > 120000) throw error("HOST_COMMAND_LAUNCH_INVALID");
        const argv = [...launch.argv], env = { ...launch.env }, executable = launch.executable, cwd = launch.cwd;
        const separator = argv.length - 4;
        if (separator < 0 || argv[separator] !== "--" || argv[separator + 1] !== "/bin/sh" || argv[separator + 2] !== "-lc" ||
          argv.slice(0, separator).some((arg) => ["--as-pid-1", "--json-status-fd", "--sync-fd"].includes(arg))) throw error("HOST_COMMAND_LAUNCH_INVALID");
        await launch.revalidate(combined);
        combined.throwIfAborted(); launch.assertCurrent();
        const layout = capabilities.bwrapLifetimeLayout(launch.includedHandles.map((handle) => handle.fd));
        argv.splice(separator, 0, ...layout.options);
        combined.throwIfAborted(); launch.assertCurrent();
        // No spread of caller spawn options, inherited environment, port or executable argument.
        record.child = nodeOps.spawn(executable, argv, { shell: false, detached: true, windowsHide: true, cwd, env, stdio: layout.stdio });
        const child = record.child;
        child.once("spawn", () => {
          record.accepted = true; record.pid = child.pid;
          // OS has duplicated the exact inherited handles; join parent close before release.
          void closeHandles();
          if (!record.observer) setupDebt();
        });
        child.once("exit", () => { record.exited = true; startCleanupClock(); });
        child.once("close", () => { record.exited = true; startCleanupClock(); void closeHandles(); });
        child.on("error", () => { startCleanupClock(); }); // Observer owns classification; setup failure must not become unhandled.
        try {
          record.observer = capabilities.observeBwrapCommand({ child, statusFd: layout.statusFd, lifeFd: layout.lifeFd,
            signal: combined, timeoutMs: launch.timeoutMs, onOutput: launch.onOutput, signalOwnedGroup });
        } catch { setupDebt(); return; }
        const observer = record.observer;
        observer.result.then((receipt) => {
          // A physical completion is published only after parent handles and lease finish below.
          if (!receipt.effectSettled && report(receipt)) { try { launch.onDebt(receipt); } catch {} }
        }, () => debt("HOST_COMMAND_OBSERVER_FAILED"));
        observer.settlement.then((receipt) => {
          if (receipt.effectSettled !== true) { debt("HOST_COMMAND_OBSERVER_FAILED"); return; }
          return finish(receipt);
        }, () => debt("HOST_COMMAND_OBSERVER_FAILED"));
      } catch (cause) {
        if (record.child) { setupDebt(); return; }
        // Synchronous spawn throw/preparation failure: no native dispatch. Release captured resources.
        const code = combined.aborted ? "HOST_COMMAND_CANCELLED" : cause?.code === "HOST_COMMAND_LAUNCH_INVALID" ? cause.code : "HOST_COMMAND_SPAWN_FAILED";
        if (!Array.isArray(launch?.includedHandles) || typeof launch?.release !== "function") { debt(code); return; }
        await finish(failureReceipt(code, false));
      }
    }
    // Promise is launched after the owned record exists; run() returns its stable cancellation identity.
    void prepare();
    return Object.freeze({ result: result.promise, settlement: settlement.promise,
      cancel() { controller.abort(error("HOST_COMMAND_CANCELLED")); record.observer?.cancel(); } });
  }
  return Object.freeze({
    run,
    cancel() { retiring = true; for (const record of records) { record.controller.abort(error("HOST_COMMAND_CANCELLED")); record.observer?.cancel(); } },
    async quiesce() {
      retiring = true;
      for (const record of records) { record.controller.abort(error("HOST_COMMAND_CANCELLED")); record.observer?.cancel(); }
      while (records.size) {
        const results = await Promise.allSettled([...records].map(record => Promise.race([
          record.settlement.promise,
          record.result.promise.then(receipt => {
            if (receipt.effectSettled !== true) throw Object.assign(error("HOST_COMMAND_CLEANUP_DEBT"), {receipt});
            return record.settlement.promise;
          }),
        ])));
        const failures = results.filter(result => result.status === "rejected").map(result => result.reason);
        if (failures.length) throw new AggregateError(failures,"HOST_COMMAND_CLEANUP_DEBT");
      }
    },
  });
}
