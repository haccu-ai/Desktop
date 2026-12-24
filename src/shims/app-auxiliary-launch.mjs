import { randomBytes } from "node:crypto";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { createAuxiliaryProcessOwner } from "./auxiliary-process.mjs";
import {
  prepareAuxiliaryLaunch,
  checkAuxiliaryCurrent,
  assertAbsentOutput,
  validateWavOutput,
} from "./auxiliary-input.mjs";
import { awaitAuxiliaryHealth } from "./auxiliary-health.mjs";
import { createAuxiliaryMarkerOps } from "./auxiliary-markers.mjs";
import { createAuxiliarySupervisorAdapter } from "./auxiliary-supervisor.mjs";

export function configureAuxiliary({
  vendorContext,
  dataRoot,
  supervisor,
  llamaArtifact,
  ffmpegArtifact,
  markerOps,
  rootDigest,
  launchAuxiliary,
  assertIncarnation,
  parentSignal,
  auxiliaryAdapter,
} = {}) {
  const artifact = (value) =>
    Object.isFrozen(value) &&
    isAbsolute(value?.path || "") &&
    /^[0-9a-f]{64}$/.test(value?.sha256 || "");
  const fallback =
    artifact(llamaArtifact) && artifact(ffmpegArtifact)
      ? createAuxiliarySupervisorAdapter({
          vendorContext,
          dataRoot,
          supervisorExecutable: supervisor,
          llamaArtifact,
          ffmpegArtifact,
          markerOps: createAuxiliaryMarkerOps({ dataRoot, rootDigest }),
        })
      : null;
  const adapter = auxiliaryAdapter ?? fallback;
  const adapterKeys = [
    "dataRoot",
    "supervisorExecutable",
    "llamaArtifact",
    "ffmpegArtifact",
    "spawnSupervisor",
    "observeListeningPort",
    "readOwnedMemory",
    "markerOps",
  ];
  if (
    adapter &&
    (Object.keys(adapter).sort().join(",") !== [...adapterKeys].sort().join(",") ||
      !["spawnSupervisor", "observeListeningPort", "readOwnedMemory"].every(
        (key) => typeof adapter[key] === "function",
      ) ||
      !adapter.markerOps ||
      Object.keys(adapter.markerOps).sort().join(",") !==
        "assertStartupClear,create,removeAfterSettled")
  )
    throw new Error("MIRA_AUXILIARY_ADAPTER_INVALID");
  const frozenAdapter = adapter ? Object.freeze(adapter) : null;
  const owner = frozenAdapter
    ? createAuxiliaryProcessOwner({
        app: Object.freeze({
          llamaArtifact: frozenAdapter.llamaArtifact,
          ffmpegArtifact: frozenAdapter.ffmpegArtifact,
          launchAuxiliary,
        }),
        assertIncarnation,
        parentSignal,
      })
    : null;
  return Object.freeze({ adapter: frozenAdapter, owner });
}

export async function launchAuxiliary({
  adapter,
  spec,
  signal,
  assertIncarnation,
  isActive,
  markerOpen,
} = {}) {
  if (!isActive() || signal?.aborted) throw new Error("MIRA_AUXILIARY_UNAVAILABLE");
  const { spawnSupervisor, observeListeningPort, readOwnedMemory, markerOps } = adapter;
  let record, physical, stop, launch, marker;
  const markerDebt = (errors) => {
    physical = new Promise(() => {});
    return attachPhysical(
      Object.assign(new AggregateError(errors, "MIRA_AUXILIARY_PROCESS_CLEANUP_DEBT"), {
        code: "MIRA_AUXILIARY_PROCESS_CLEANUP_DEBT",
      }),
    );
  };
  const attachPhysical = (error) => {
    if (physical) Object.defineProperty(error, "physicalSettlement", { value: physical });
    return error;
  };
  try {
    try {
      // Startup rejects every old marker once; creation separately admits
      // only live markers owned by this incarnation.
      marker = await markerOps.create({ nonce: randomBytes(32).toString("hex") });
    } catch (error) {
      throw markerDebt([error]);
    }
    launch = prepareAuxiliaryLaunch.call(adapter, spec, { assertIncarnation });
    checkAuxiliaryCurrent(launch.files, assertIncarnation);
    if (launch.payloadKind === "ffmpeg") await assertAbsentOutput(launch.output);
    checkAuxiliaryCurrent(launch.files, assertIncarnation);
    const bearer = launch.payloadKind === "llama" ? randomBytes(32).toString("base64url") : null;
    const env = bearer ? Object.freeze({ LLAMA_API_KEY: bearer }) : Object.freeze({});
    record = await spawnSupervisor({
      payloadKind: launch.payloadKind,
      marker,
      argv: launch.argv,
      env,
      signal,
    });
    let resolvePhysical,
      physicallySettled = false,
      endpointEnded = false;
    physical = new Promise((resolve) => {
      resolvePhysical = resolve;
    });
    if (
      !record ||
      typeof record.waitClose !== "function" ||
      typeof record.sendStop !== "function" ||
      !record.protocol
    )
      throw new Error("MIRA_AUXILIARY_PROTOCOL_INVALID");
    let stopped = false;
    stop = () => {
      if (!stopped) {
        stopped = true;
        record.sendStop();
      }
    };
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
    // Capture the physical join immediately, before health or any reporting failure.
    const observeEnd = (promise) =>
      Promise.resolve(promise).finally(() => {
        endpointEnded = true;
      });
    const native = Promise.all([observeEnd(record.waitClose()), observeEnd(record.protocol)]).then(
      ([close, protocol]) => {
        if (
          close.code !== 0 ||
          close.signal !== null ||
          (protocol.exitCode === null) === (protocol.signal === null)
        )
          throw new Error("MIRA_AUXILIARY_PROTOCOL_INVALID");
        physicallySettled = true;
        resolvePhysical();
        return protocol;
      },
    );
    native.catch(() => {});
    physical = physical.then(() => {
      signal?.removeEventListener("abort", stop);
      return markerOps.removeAfterSettled(marker);
    });
    const cleanup = physical;
    cleanup.catch(() => {});
    const assertCurrent = () => {
      if (endpointEnded || stopped || !isActive() || signal?.aborted)
        throw new Error("MIRA_AUXILIARY_UNAVAILABLE");
    };
    // Health is a loading observation, not the child operational outcome.  It
    // starts now, is observed now, and is returned to the caller without
    // making a healthy endpoint look like a completed native process.
    const health = launch.payloadKind === "llama"
      ? (async () => {
          const deadline = Date.now() + 120000;
          const endpoint = await Promise.race([
            observeListeningPort(record, { timeoutMs: Math.max(1, deadline - Date.now()) }),
            native.then(() => { throw new Error("MIRA_AUXILIARY_UNAVAILABLE"); }),
          ]);
          assertCurrent();
          const model = await awaitAuxiliaryHealth({
            origin: endpoint.origin,
            bearer,
            signal,
            deadlineMs: Math.max(1, deadline - Date.now()),
          });
          assertCurrent();
          return Object.freeze({
            origin: endpoint.origin,
            bearer,
            model,
            context: launch.context,
            signal,
            assertCurrent,
          });
        })()
      : null;
    health?.catch(() => {});
    const operational = health
      ? Promise.race([
          native,
          health.then(
            () => new Promise(() => {}),
            (error) => {
              stop();
              throw attachPhysical(error);
            },
          ),
        ])
      : native;
    const settled = (async () => {
      let primary;
      try {
        const protocol = await operational;
        if (launch.payloadKind === "ffmpeg") {
          if (protocol.exitCode !== 0 || protocol.signal !== null || protocol.stopped)
            throw new Error("MIRA_AUXILIARY_OUTPUT_INVALID");
          await validateWavOutput(launch.output, { open: markerOpen });
        }
        checkAuxiliaryCurrent(launch.files, assertIncarnation);
        return Object.freeze({
          exitCode: protocol.exitCode,
          signal: protocol.signal,
          stopped: protocol.stopped,
        });
      } catch (error) {
        primary = error;
        if (error.code === "MIRA_AUXILIARY_PROCESS_CLEANUP_DEBT") {
          // Failed verifier close is not a completed file lifetime, despite native exit.
          physical = new Promise(() => {});
        }
        stop();
        throw attachPhysical(error);
      } finally {
        // Cleanup errors remain debt even when the process itself is physically gone.
        if (!primary || physicallySettled) {
          try {
            await cleanup;
          } catch (error) {
            const debt = new AggregateError(
              primary ? [primary, error] : [error],
              "MIRA_AUXILIARY_PROCESS_CLEANUP_DEBT",
            );
            throw attachPhysical(debt);
          }
        }
      }
    })();
    settled.catch(() => {});
    return Object.freeze({
      handle: record.handle,
      health,
      async observeMemory() {
        // A completed endpoint is distinct from an invalid ownership read.
        // The monitor may join this exact producer's verified settlement;
        // it must not invent a final zero-RSS sample after process exit.
        const ended = () => Object.assign(new Error("MIRA_AUXILIARY_MEMORY_ENDED"), {
          code: "MIRA_AUXILIARY_MEMORY_ENDED", physicalSettlement: settled,
        });
        if (endpointEnded) throw ended();
        assertCurrent();
        let observation;
        try { observation = await readOwnedMemory(record); }
        catch (error) {
          if (endpointEnded || error?.code === "MIRA_AUXILIARY_MEMORY_PROCESS_ENDED" && error.nativeClose === record.waitClose()) throw ended();
          throw error;
        }
        if (endpointEnded) throw ended();
        assertCurrent();
        return observation;
      },
      retire: stop,
      settled,
    });
  } catch (error) {
    if (record) {
      try {
        stop?.();
      } catch (cleanup) {
        error.cleanupErrors = [cleanup];
      }
      throw Object.hasOwn(error, "physicalSettlement") ? error : attachPhysical(error);
    }
    if (!marker) throw error;
    // Report the operation now; marker cleanup remains a separately owned physical join.
    physical = Promise.resolve().then(() => markerOps.removeAfterSettled(marker));
    physical.catch(() => {});
    throw attachPhysical(error);
  }
}
