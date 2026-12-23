import { readCheckedFile } from "../lib/checked-read.mjs";
import { prepareLibraryDirectory } from "../plugins/local-runtime/model-library.mjs";
import { recoverWindowsSearch } from "./windows-search-recovery.mjs";
import { assertSearchBrowserSettled } from "./search-browser-process.mjs";
import { spawn } from "node:child_process";
import { onceClose } from "./app-child-transport.mjs";
import { dirname, isAbsolute, join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, realpath, lstat } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { atomicReplaceFile } from "../lib/atomic-file.mjs";
import { observeLlamaListeningPort } from "./llama-listening-port.mjs";

export function canonicalVendorLaunchContext(executable, baseEnv = process.env) {
  const env = { ...baseEnv };
  delete env.LD_LIBRARY_PATH;
  delete env.LD_PRELOAD;
  delete env.LD_AUDIT;
  delete env.GGML_BACKEND_PATH;
  return { cwd: dirname(executable), env };
}

// F0-15 — mechanical typed projection of one AppProcess incarnation's owned
// writer state for the composition caller's Pi versioned-store admission.
// S-APP stays policy-blind: it reports the exact fields, never a decision.
export function incarnationQuiescenceEvidence(state) {
  if (!state || typeof state !== "object") throw new TypeError("MIRA_INCARNATION_STATE_INVALID");
  return Object.freeze({
    acquired: state.acquired === true,
    phase: typeof state.phase === "string" ? state.phase : null,
    ownedWriter: state.lease !== undefined && state.lease !== null,
    dead: state.dead === true,
    stopping: state.stopping === true,
  });
}

export function captureLaunchEnvironment(executable) {
  const context = canonicalVendorLaunchContext(executable);
  const env = Object.freeze(
    Object.fromEntries(Object.entries(context.env).filter(([key]) => !/^LLAMA_/i.test(key))),
  );
  return Object.freeze({
    cwd: context.cwd,
    env,
    keys: Object.freeze(Object.keys(env).sort()),
  });
}

export const probe = (port, signal) =>
  new Promise((done) => {
    const socket = connect({ host: "127.0.0.1", port });
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      done(value);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    signal?.addEventListener("abort", () => finish(false), { once: true });
  });

export function runCycleAModelFacts({
  repoRoot, binary, args, signal,
  runCycleAChild, context,
} = {}) {
  if (
    !repoRoot ||
    !isAbsolute(binary || "") ||
    !Array.isArray(args) ||
    !(
      (args.length === 1 && args[0] === "devices") ||
      (args.length === 4 && args[0] === "projector" && typeof args[3] === "string" && isAbsolute(args[3]) && typeof args[1] === "string" && isAbsolute(args[1]) && typeof args[2] === "string" && /^[A-Za-z0-9_.:-]+$/.test(args[2])) ||
      (args.length === 2 && args[0] === "model" && typeof args[1] === "string")
    )
  )
    throw new Error("PHASE3_CYCLE_A_HELPER_MISSING");
  const executable = join(dirname(binary), "mira-cycle-a-facts");
  return runCycleAChild(executable, args, { timeout: 60000, signal, context: context(executable),
    ...(args[0] === "projector" && { successExitCodes: [0, 3], includeExitCode: true }) });
}

export function runCycleBFit({ binary, args, signal, runCycleAChild, context } = {}) {
  if (
    !isAbsolute(binary || "") ||
    !Array.isArray(args) ||
    !args.every((arg) => typeof arg === "string" && !arg.includes("\0"))
  )
    throw new Error("PHASE3_CYCLE_B_FIT_ARGUMENTS_INVALID");
  const executable = join(dirname(binary), "llama-fit-params");
  const launch = context(executable);
  launch.env = Object.fromEntries(
    Object.entries(launch.env).filter(([key]) => !/^LLAMA_/i.test(key)),
  );
  return runCycleAChild(executable, args, {
    timeout: 60000,
    signal,
    context: launch,
    rawStdout: true,
    errorPrefix: "PHASE3_CYCLE_B_FIT",
  });
}

export function runModelDownload({ downloader, url, outputPath, signal, runCycleAChild } = {}) {
  if (
    !downloader ||
    downloader.component !== "llama-downloader-linux-x86_64" ||
    !isAbsolute(downloader.root || "") ||
    typeof url !== "string" ||
    !url.startsWith("https://huggingface.co/") ||
    !isAbsolute(outputPath || "") ||
    outputPath.includes("\0")
  )
    throw new Error("MIRA_MODEL_DOWNLOAD_INVALID");
  const executable = join(downloader.root, "bin", "llama");
  return runCycleAChild(
    executable,
    ["download", "--model-url", url, "--model", outputPath, "--no-mmproj"],
    {
      timeout: 7200000,
      signal,
      errorPrefix: "MIRA_MODEL_DOWNLOAD",
      context: {
        cwd: dirname(executable),
        // The pinned downloader needs an explicit trust-store path in this stripped environment.
        env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", LC_ALL: "C.UTF-8", TZ: "UTC", SSL_CERT_FILE: "/etc/ssl/certs/ca-certificates.crt" },
      },
    },
  );
}

export async function directoryIdentity({ supervisor, dataRoot, runCycleAChild, platform = process.platform } = {}) {
  if (!["linux", "win32"].includes(platform)) throw new Error("MIRA_DIRECTORY_ID_INVALID");
  if (typeof runCycleAChild !== "function") throw new Error("MIRA_DIRECTORY_ID_SPAWN_FAILED");
  let output;
  try {
    ({ stdout: output } = await runCycleAChild(supervisor, ["--directory-id", dataRoot], {
      timeout: 5000,
      errorPrefix: "MIRA_DIRECTORY_ID",
    }));
  } catch (error) {
    if (error?.message === "MIRA_DIRECTORY_ID_ABORTED") throw error;
    throw new Error(
      error?.message === "MIRA_DIRECTORY_ID_FAILED"
        ? "MIRA_DIRECTORY_ID_TIMEOUT"
        : "MIRA_DIRECTORY_ID_SPAWN_FAILED",
    );
  }
  const match =
    /^\{"v":1,"event":"directory-id","platform":"(linux|win32)","id":"([0-9a-f]+)"\}\n$/.exec(
      output,
    );
  if (!match || match[1] !== platform) throw new Error("MIRA_DIRECTORY_ID_INVALID");
  return `${match[1]}\0${match[2]}`;
}

export function spawnVendor({ supervisor, args, context, onSpawn, onExit } = {}) {
  const child = spawn(supervisor, args, {
    cwd: context.cwd,
    env: context.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const closePromise = onceClose(child);
  child.once("spawn", onSpawn);
  child.once("exit", onExit);
  return Object.freeze({ child, closePromise });
}

export async function acquireVendor({
  state, directoryIdentity, markerExists,
  acquireLegacyGuard, probe, releaseIncarnation,
  directoryResolved, leaseOpened, acquisitionCompleted,
} = {}) {
  const before = state();
  if (before.acquired || before.lease) throw new Error("MIRA_INCARNATION_ALREADY_ACQUIRED");
  await mkdir(before.dataRoot, { recursive: true, mode: 0o700 });
  const dataRoot = await realpath(before.dataRoot);
  await before.auxiliaryAdapter?.markerOps.assertStartupClear();
  const identity = await directoryIdentity();
  const digest = createHash("sha256").update(identity).digest("hex");
  const leaseName = `mira-incarnation-${digest}`;
  if (process.platform !== "linux" && process.platform !== "win32")
    throw new Error("MIRA_PLATFORM_UNSUPPORTED");
  const endpoint = process.platform === "linux" ? `\0${leaseName}` : `\\\\.\\pipe\\${leaseName}`;
  const lease = createServer();
  try {
    await new Promise((resolveListen, rejectListen) =>
      lease.listen(endpoint, resolveListen).once("error", rejectListen),
    );
  } catch (error) {
    if (error.code === "EADDRINUSE") throw new Error("MIRA_INCARNATION_LIVE");
    throw error;
  }
  directoryResolved(dataRoot, digest, leaseName, endpoint, join(dataRoot, "containment.debt"));
  leaseOpened(lease);
  try {
    if (await markerExists()) throw new Error("MIRA_CONTAINMENT_CLEANUP_DEBT");
    if (process.platform === "linux") await acquireLegacyGuard();
    const { MIRA_WINDOWS_BROWSER_DATA_ROOT: windowsRoot, MIRA_SEARCH_RECOVERY_POWERSHELL: shell } = process.env;
    if (windowsRoot && shell) await recoverWindowsSearch(dataRoot, windowsRoot, shell);
    await assertSearchBrowserSettled(dataRoot);
    const now = state();
    if (now.llamaPort !== 0 && (await probe(now.llamaPort, now.parentSignal)))
      throw new Error("LLAMA_PORT_OCCUPIED_AMBIGUOUS");
    acquisitionCompleted();
  } catch (error) {
    await releaseIncarnation({ clean: true });
    throw error;
  }
}

export async function spawnAcquired({
  state,
  createMarker,
  spawnAttemptStarted,
  supervisorSpawned,
  childInstalled,
  endpointObserved,
  childExited,
} = {}) {
  const before = state();
  if (!before.acquired || !before.lease) throw new Error("MIRA_INCARNATION_NOT_ACQUIRED");
  if (before.spawnAttempted) throw new Error("MIRA_SUPERVISOR_SPAWN_DUPLICATE");
  // DP16: an unfinished one-time bind is rejected, not queued.  The primary
  // launch cannot pass an unresolved bind into a spawn.
  if (before.mcpBindPending) throw new Error("MIRA_MCP_CONFIGURATION_UNAVAILABLE");
  if (before.parentSignal.aborted)
    throw before.parentSignal.reason || new Error("PHASE2_START_ABORTED");
  spawnAttemptStarted();
  const presetPath = join(before.dataRoot, "local-runtime/models.ini");
  if (before.initializeModelPreset) {
    await mkdir(dirname(presetPath), { recursive: true, mode: 0o700 });
    let present = false;
    try {
      const entry = await lstat(presetPath);
      if (!entry.isFile() || entry.isSymbolicLink()) throw new Error("MIRA_MODEL_PRESET_INVALID");
      present = true;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    if (!present) {
      await atomicReplaceFile(presetPath, "");
      if ((await readCheckedFile(presetPath, await lstat(presetPath))).length !== 0)
        throw new Error("MIRA_MODEL_PRESET_READBACK_FAILED");
    }
  }
  const modelsDirectory = await prepareLibraryDirectory(before.dataRoot);
  await createMarker();
  const launch = state();
  const bearer = randomBytes(32).toString("base64url");
  const captured = launch.launchEnvironment || captureLaunchEnvironment(launch.binary);
  const env = { ...captured.env };
  env.LLAMA_API_KEY = bearer;
  const configuration = launch.assertMcpConfiguration
    ? await launch.assertMcpConfiguration()
    : undefined;
  // Reassert the same acquired lease/parent lifecycle immediately before the
  // irreversible spawn, after all asynchronous preparation/revalidation: a
  // retirement or parent abort that lands during the asynchronous MCP config
  // seam must not produce a primary that a concurrent quiescence pass has
  // already passed.
  const preSpawn = state();
  if (!preSpawn.acquired || !preSpawn.lease)
    throw new Error("MIRA_INCARNATION_NOT_ACQUIRED");
  if (preSpawn.parentSignal.aborted)
    throw preSpawn.parentSignal.reason || new Error("PHASE2_START_ABORTED");
  const args = [
    "--models-dir",
    modelsDirectory,
    "--models-preset",
    presetPath,
    "--no-models-autoload",
    "--jinja",
    "--no-agent",
    "--no-ui-mcp-proxy",
    ...(configuration ? ["--mcp-servers-config", configuration] : []),
    "--cors-origins",
    "localhost",
    "--host",
    "127.0.0.1",
    "--port",
    String(launch.llamaPort),
  ];
  const supervisorArgs =
    process.platform === "linux"
      ? [
          "--owner-pid",
          String(process.pid),
          "--containment-marker",
          launch.markerPath,
          "--containment-root",
          launch.legacyDigest,
          "--containment-nonce",
          launch.markerNonce,
          "--",
          launch.binary,
          ...args,
        ]
      : ["--", launch.binary, ...args];
  if (process.platform === "linux" && !isAbsolute(launch.markerPath))
    throw new Error("MIRA_CONTAINMENT_MARKER_IO");
  supervisorSpawned(false);
  const launched = spawnVendor({
    supervisor: launch.supervisor,
    args: supervisorArgs,
    context: { cwd: captured.cwd, env },
    onSpawn: () => supervisorSpawned(true),
    onExit: childExited,
  });
  const endpoint =
    launch.llamaPort === 0
      ? observeLlamaListeningPort(launched.child, launch.parentSignal)
      : undefined;
  childInstalled(launched.child, launched.closePromise, bearer);
  launched.child.stderr.resume();
  let record = "";
  const handshake = new Promise((resolveHandshake, rejectHandshake) => {
    launched.child.once("error", (cause) =>
      rejectHandshake(Object.assign(new Error("MIRA_SUPERVISOR_SPAWN_FAILED"), { cause })),
    );
    launched.child.stdout.on("data", (chunk) => (record += chunk));
    launched.child.stdout.once("end", resolveHandshake);
    launched.closePromise.then(() => resolveHandshake());
  });
  let timeoutId;
  const timeout = new Promise((_, rejectTimeout) => {
    timeoutId = setTimeout(
      () => rejectTimeout(new Error("MIRA_SUPERVISOR_HANDSHAKE_TIMEOUT")),
      5000,
    );
  });
  try {
    await Promise.race([handshake, timeout]);
  } finally {
    clearTimeout(timeoutId);
  }
  if (launch.parentSignal.aborted)
    throw launch.parentSignal.reason || new Error("PHASE2_START_ABORTED");
  const match = /^\{"v":1,"event":"child","pid":([1-9][0-9]*)\}\n$/.exec(record);
  if (!match || launched.child.exitCode !== null)
    throw new Error("MIRA_SUPERVISOR_HANDSHAKE_INVALID");
  const port = endpoint ? await endpoint.promise : launch.llamaPort;
  endpointObserved(Number(match[1]), port);
  return { port, bearer, signal: launch.parentSignal };
}

// A failed desktop shutdown must not stay alive solely for this socket.
// Never close it early: let the kernel release it on natural exit, only
// after physical child settlement and rechecking the durable exclusion.
export async function unrefFailedDesktopLease(lease, release, children, markers) {
  if (!lease?.listening || !release || !children) return;
  if (await release.then(() => true, () => false)) return;
  await children;
  await markers.verifyExactMarker();
  lease.unref();
}
