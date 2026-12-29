const fail = (code) => Object.assign(new Error(code), { code });

// The ticket is deliberately opaque. This module owns Host semantics only; the sole
// child-process path is AppProcess -> host-command-runner through consumeLaunch().
export function createCommandCapabilities({
  assertIncarnation = () => {},
  observeBwrapCommand,
  bwrapLifetimeLayout,
} = {}) {
  if (typeof observeBwrapCommand !== "function" || typeof bwrapLifetimeLayout !== "function")
    throw fail("HOST_COMMAND_CAPABILITY_INVALID");
  const launches = new WeakMap();
  let retiring = false;
  return Object.freeze({
    mint(record) {
      assertIncarnation();
      if (retiring) throw fail("HOST_COMMAND_CANCELLED");
      const ticket = Object.freeze({});
      launches.set(ticket, Object.freeze(record));
      return ticket;
    },
    consumeLaunch(ticket) {
      assertIncarnation();
      if (retiring || !launches.has(ticket)) throw fail("HOST_LAUNCH_INVALID");
      const launch = launches.get(ticket);
      launch.assertCurrent();
      launches.delete(ticket);
      return launch;
    },
    observeBwrapCommand,
    bwrapLifetimeLayout,
    beginRetire() {
      retiring = true;
    },
  });
}

export async function executeHostCommand({
  sandbox,
  lease,
  commandCapabilities,
  runHostCommand,
  timeoutSeconds = 30, onOutput,
} = {}) {
  let handle;
  try {
    if (
      !sandbox?.layout ||
      !commandCapabilities ||
      typeof runHostCommand !== "function" ||
      !Number.isInteger(timeoutSeconds) ||
      timeoutSeconds < 1 ||
      timeoutSeconds > 120
    )
      throw fail("HOST_INPUT_INVALID");
    lease.assertCurrent();
    lease.setScope({ paths: [sandbox.cwd] });
    const record = Object.freeze({
      operationClass: "host_run",
      executable: sandbox.executable,
      argv: sandbox.argv,
      env: sandbox.env,
      cwd: sandbox.cwd,
      includedHandles: sandbox.includedHandles,
      timeoutMs: timeoutSeconds * 1000, onOutput,
      revalidate: sandbox.revalidate,
      assertCurrent: () => lease.assertCurrent(),
      async release(receipt) {
        if (receipt?.effectSettled !== true) throw fail("HOST_COMMAND_CLEANUP_DEBT");
        await sandbox.release();
        await lease.release();
      },
      onDebt(receipt) {
        lease.markDebt(fail("HOST_COMMAND_CLEANUP_DEBT", receipt));
      },
    });
    // Minting is the final synchronous admission boundary; no await may occur before
    // the one opaque ticket crosses into the sole S-APP runner.
    const ticket = commandCapabilities.mint(record);
    handle = runHostCommand(ticket, { signal: lease.signal });
  } catch (error) {
    try {
      await sandbox?.release();
      await lease?.release();
    } catch (cleanup) {
      const debt = Object.assign(new AggregateError([error, cleanup], "HOST_COMMAND_CLEANUP_DEBT", { cause: error }),
        { code: "HOST_COMMAND_CLEANUP_DEBT" });
      lease?.markDebt?.(debt);
      throw debt;
    }
    throw error;
  }
  if (!handle || typeof handle.result?.then !== "function") {
    lease.markDebt(fail("HOST_COMMAND_CLEANUP_DEBT"));
    throw fail("HOST_COMMAND_CLEANUP_DEBT");
  }
  return handle.result;
}
