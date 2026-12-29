import {canonicalPiRoot} from "./pi-payload-loader.mjs";
import {fileURLToPath} from "node:url";
import { canonicalVendorLaunchContext } from "./vendor-environment.mjs";
import { listeningAnnouncement } from "./llama-listening-port.mjs";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";

const fail = (code) => Object.assign(new Error(code), { code });
const onceClose = (child) =>
  new Promise((resolve) =>
    child.once("close", (code, signal) => resolve(Object.freeze({ code, signal }))),
  );
const stderrStates = new WeakMap();

// Pinned llama-server auxiliary startup announcement: server_on_listening
// emits "listening on %s" through the twelve-character SRV_INF prefix, i.e.
// "srv  server_on_li: listening on http://127.0.0.1:<port>" newline, with the
// vendor's normal "M.ss.ms.us I " logging prefix.  The complete line must be
// present inside the retained spawn-time capture.

// The native supervisor can emit llama's listening line before its stdout
// handshake.  Subscribe at spawn time and retain only the bounded evidence the
// port projection needs; a later observer must never depend on an unreadable
// stream buffer still containing that line.
function observeStderrFromSpawn(stream) {
  let bytes = 0,
    text = "",
    terminal = null,
    endpoint = null;
  const waiters = new Set();
  const settle = () => {
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      terminal ? waiter.reject(terminal) : waiter.resolve(endpoint);
    }
    waiters.clear();
  };
  const invalidate = () => {
    if (!terminal && !endpoint) {
      terminal = fail("MIRA_AUXILIARY_PORT_INVALID");
      settle();
    }
  };
  stream.on("data", (chunk) => {
    if (terminal || endpoint) return;
    const retained = Math.max(0, 8192 - bytes);
    bytes += chunk.length;
    if (retained) text += Buffer.from(chunk).subarray(0, retained).toString("utf8");
    const match = listeningAnnouncement.exec(text);
    if (match) {
      if (match[1].startsWith("0") || Number(match[1]) > 65535) return invalidate();
      endpoint = Object.freeze({ origin: `http://127.0.0.1:${match[1]}` });
      return settle();
    }
    if (bytes > 8192) invalidate();
  });
  stream.once("error", invalidate);
  stream.once("end", invalidate);
  stream.once("close", invalidate);
  // Keep data flowing immediately; this is the only stderr drain/observer.
  stream.resume();
  return Object.freeze({
    wait(timeoutMs) {
      if (endpoint) return Promise.resolve(endpoint);
      if (terminal) return Promise.reject(terminal);
      return new Promise((resolve, reject) => {
        const waiter = {
          resolve,
          reject,
          timer: setTimeout(() => {
            waiters.delete(waiter);
            reject(fail("MIRA_AUXILIARY_PORT_INVALID"));
          }, timeoutMs),
        };
        waiters.add(waiter);
      });
    },
  });
}
const parseProtocol = (child) => {
  let resolveHandshake,
    rejectHandshake,
    resolveReceipt,
    rejectReceipt,
    bytes = 0,
    text = "",
    closed = false,
    haveHandshake = false;
  const handshake = new Promise((resolve, reject) => {
    resolveHandshake = resolve;
    rejectHandshake = reject;
  });
  handshake.catch(() => {});
  const receipt = new Promise((resolve, reject) => {
    resolveReceipt = resolve;
    rejectReceipt = reject;
  });
  receipt.catch(() => {});
  const reject = (error) => {
    if (closed) return;
    closed = true;
    rejectHandshake(error);
    rejectReceipt(error);
  };
  child.stdout.on("data", (chunk) => {
    bytes += chunk.length;
    text += chunk;
    if (bytes > 8192) return reject(fail("MIRA_AUXILIARY_PROTOCOL_INVALID"));
    const line = text.indexOf("\n");
    if (line < 0) return;
    try {
      const value = JSON.parse(text.slice(0, line));
      if (
        JSON.stringify(Object.keys(value).sort()) !== JSON.stringify(["event", "pid", "v"]) ||
        value.v !== 1 ||
        value.event !== "child" ||
        !Number.isSafeInteger(value.pid) ||
        value.pid < 1
      )
        throw fail("MIRA_AUXILIARY_PROTOCOL_INVALID");
      if (!haveHandshake) {
        haveHandshake = true;
        resolveHandshake(Object.freeze({ payloadPid: value.pid }));
      }
    } catch (error) {
      reject(error.code ? error : fail("MIRA_AUXILIARY_PROTOCOL_INVALID"));
    }
  });
  child.stdout.once("end", () => {
    if (closed) return;
    closed = true;
    const lines = text.split("\n");
    if (!haveHandshake || lines.pop() !== "" || lines.length !== 2) {
      const error = fail("MIRA_AUXILIARY_PROTOCOL_INVALID");
      rejectHandshake(error);
      return rejectReceipt(error);
    }
    try {
      const childRecord = JSON.parse(lines[0]),
        settled = JSON.parse(lines[1]);
      if (
        JSON.stringify(Object.keys(childRecord).sort()) !== JSON.stringify(["event", "pid", "v"]) ||
        childRecord.v !== 1 ||
        childRecord.event !== "child" ||
        !Number.isSafeInteger(childRecord.pid) ||
        childRecord.pid < 1 ||
        JSON.stringify(Object.keys(settled).sort()) !==
          JSON.stringify(["event", "exitCode", "signal", "stopped", "v"]) ||
        settled.v !== 1 ||
        settled.event !== "auxiliary-settled" ||
        typeof settled.stopped !== "boolean" ||
        !(
          (Number.isSafeInteger(settled.exitCode) && settled.signal === null) ||
          (settled.exitCode === null && Number.isSafeInteger(settled.signal))
        )
      )
        throw fail("MIRA_AUXILIARY_PROTOCOL_INVALID");
      resolveReceipt(Object.freeze(settled));
    } catch (error) {
      rejectReceipt(error.code ? error : fail("MIRA_AUXILIARY_PROTOCOL_INVALID"));
    }
  });
  child.once("error", (error) =>
    reject(Object.assign(fail("MIRA_AUXILIARY_SPAWN_FAILED"), { cause: error })),
  );
  child.once("close", () => {
    if (!closed) reject(fail("MIRA_AUXILIARY_PROTOCOL_INVALID"));
  });
  return Object.freeze({ handshake, receipt });
};

// Shared operation-local reader; process/marker ownership stays with its caller.
export const readAuxiliarySupervisorProtocol = parseProtocol;

export function createAuxiliarySupervisorAdapter({
  vendorContext = canonicalVendorLaunchContext,
  dataRoot,
  supervisorExecutable,
  llamaArtifact,
  ffmpegArtifact,
  markerOps,
}) {
  async function spawnSupervisor({ payloadKind, marker, argv, env, signal }) {
    if (
      !["llama", "ffmpeg"].includes(payloadKind) ||
      !marker ||
      !Array.isArray(argv) ||
      !env ||
      signal?.aborted
    )
      throw fail("MIRA_AUXILIARY_PROTOCOL_INVALID");
    const executable = payloadKind === "llama" ? llamaArtifact.path : ffmpegArtifact.path;
    const context = (payloadKind === "llama" ? vendorContext : canonicalVendorLaunchContext)(executable);
    const cleanEnv = Object.fromEntries(
      Object.entries(context.env).filter(([key]) => !/^LLAMA_/i.test(key)),
    );
    Object.assign(cleanEnv, env);
    return launchContained(supervisorExecutable,marker,executable,argv,cleanEnv);
  }
  async function observeListeningPort(record, { timeoutMs }) {
    if (!record?.stderr || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1)
      throw fail("MIRA_AUXILIARY_PORT_INVALID");
    const state = stderrStates.get(record.stderr);
    if (!state) throw fail("MIRA_AUXILIARY_PORT_INVALID");
    const [endpoint] = await Promise.all([state.port.wait(timeoutMs), state.handshake]);
    return Object.freeze({ ...endpoint, payloadPid: record.payloadPid });
  }
  async function readOwnedMemory(record) {
    try {
      const state = stderrStates.get(record?.stderr);
      if (!state) throw fail("MIRA_AUXILIARY_MEMORY_INVALID");
      const handshake = await state.handshake;
      const payloadPid = handshake?.payloadPid;
      if (!Number.isSafeInteger(payloadPid) || payloadPid < 1)
        throw fail("MIRA_AUXILIARY_MEMORY_INVALID");
      const ended = () => Object.assign(fail("MIRA_AUXILIARY_MEMORY_PROCESS_ENDED"), { nativeClose: record.waitClose() });
      let text;
      try { text = await readFile(`/proc/${payloadPid}/status`, "utf8"); }
      catch (error) { if (error?.code === "ENOENT") throw ended(); throw error; }
      // Linux drops memory fields after exit, before the parent reaps the
      // child. Confirm the exact owned zombie; no fabricated RSS sample.
      if (/^State:\s+Z\b/m.test(text) &&
          new RegExp(`^Pid:\\s+${payloadPid}\\s*$`, "m").test(text) &&
          new RegExp(`^PPid:\\s+${state.supervisorPid}\\s*$`, "m").test(text)) throw ended();
      const field = (name) => [...text.matchAll(new RegExp(`^${name}:\\s+([0-9]+) kB\\s*$`, "gm"))];
      const rss = field("VmRSS"),
        peak = field("VmHWM");
      if (rss.length !== 1 || peak.length !== 1) throw fail("MIRA_AUXILIARY_MEMORY_INVALID");
      const bytes = (match) => {
        const value = Number(match[1]);
        if (!Number.isSafeInteger(value) || value > Math.floor(Number.MAX_SAFE_INTEGER / 1024))
          throw fail("MIRA_AUXILIARY_MEMORY_INVALID");
        return value * 1024;
      };
      return Object.freeze({ ownedRssBytes: bytes(rss[0]), ownedPeakBytes: bytes(peak[0]) });
    } catch (error) {
      throw ["MIRA_AUXILIARY_MEMORY_INVALID", "MIRA_AUXILIARY_MEMORY_PROCESS_ENDED"].includes(error?.code)
        ? error
        : fail("MIRA_AUXILIARY_MEMORY_INVALID");
    }
  }
  return Object.freeze({
    dataRoot,
    supervisorExecutable,
    llamaArtifact,
    ffmpegArtifact,
    spawnSupervisor,
    observeListeningPort,
    readOwnedMemory,
    markerOps,
  });
}


// Same native subreaper, marker and physical settlement protocol, but the
// package host has a fixed application entry and no vendor credentials.
export function startPackageHost({supervisorExecutable,marker,root}) {
  return launchContained(supervisorExecutable,marker,process.execPath,
    [fileURLToPath(new URL("../runtime/pi-package-host.mjs",import.meta.url)),root,canonicalPiRoot()],
    {HOME:root,TMPDIR:root,PATH:"/usr/local/bin:/usr/bin:/bin",XDG_CACHE_HOME:root+"/cache",
     PI_OFFLINE:"1",PI_SKIP_VERSION_CHECK:"1",PI_TELEMETRY:"0",PI_CODING_AGENT_DIR:root+"/agent",
     GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1"},root);
}

function launchContained(supervisorExecutable,marker,executable,argv,cleanEnv,cwd=dirname(executable)) {
  const args = [
    "--auxiliary",
    "--owner-pid",
    String(process.pid),
    "--containment-marker",
    marker.path,
    "--containment-root",
    marker.identity.root,
    "--containment-nonce",
    marker.identity.nonce,
    "--",
    executable,
    ...argv,
  ];
  const child = spawn(supervisorExecutable, args, {
    cwd,
    env: cleanEnv,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const closed = onceClose(child),
    parsed = parseProtocol(child),
    stderr = child.stderr;
  stderrStates.set(stderr, { port: observeStderrFromSpawn(stderr), handshake: parsed.handshake, supervisorPid: child.pid });
  child.stdin.on("error", () => {});
  let stop = false;
  const sendStop = () => {
    if (stop) return;
    stop = true;
    try {
      child.stdin.write("STOP\n");
      child.stdin.end();
    } catch {}
  };
  let payloadPid;
  parsed.handshake.then(
    (value) => {
      payloadPid = value.payloadPid;
    },
    () => {},
  );
  return Object.freeze({
    handle: Object.freeze({}),
    protocol: parsed.receipt,
    stderr,
    get payloadPid() {
      return payloadPid;
    },
    sendStop,
    waitClose: () => closed,
  });
}
