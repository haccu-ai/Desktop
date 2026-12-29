import { isImageFitBasis } from "./auxiliary-input.mjs";
import { createHash } from "node:crypto";

const fail = (code) => Object.assign(new Error(code), { code });
const roles = Object.freeze({
  embedding: ["model"],
  image: ["model", "projector"],
  asr: ["model", "projector"],
  "audio-conversion": ["input", "output"],
});
const closedKeys = (value, keys) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join(",") === [...keys].sort().join(",");
const artifactKeys = ["role", "path", "bytes", "sha256", "handle", "assertCurrent", "release"];
const outputKeys = ["role", "path", "handle", "assertCurrent", "release"];
const reserved = new RegExp(
  "^(--(?:host|port|device|n-gpu-layers|models-dir|models-preset|offline|agent|" +
    "no-agent|ui-mcp-proxy|no-ui-mcp-proxy)|(?:-h|--help))(?:=|$)",
);

function assertFile(file, role) {
  const keys = role === "output" ? outputKeys : artifactKeys;
  if (
    !closedKeys(file, keys) ||
    file.role !== role ||
    typeof file.path !== "string" ||
    !file.path.startsWith("/") ||
    typeof file.assertCurrent !== "function" ||
    typeof file.release !== "function" ||
    !file.handle
  )
    throw fail("MIRA_AUXILIARY_PROCESS_INVALID");
  if (
    role !== "output" &&
    (!Number.isSafeInteger(file.bytes) || file.bytes < 0 || !/^[0-9a-f]{64}$/.test(file.sha256))
  )
    throw fail("MIRA_AUXILIARY_PROCESS_INVALID");
}
function assertSpec(app, spec) {
  if (
    !spec ||
    typeof spec !== "object" ||
    !Object.hasOwn(roles, spec.class) ||
    !closedKeys(spec.verifiedArtifact, ["path", "sha256"]) ||
    !closedKeys(spec.argvBasis, ["class", "tokens", "digest"]) ||
    !Array.isArray(spec.ownedFiles)
  )
    throw fail("MIRA_AUXILIARY_PROCESS_INVALID");
  if (
    spec.verifiedArtifact !==
    (spec.class === "audio-conversion" ? app.ffmpegArtifact : app.llamaArtifact)
  )
    throw fail("MIRA_AUXILIARY_PROCESS_INVALID");
  if (
    spec.argvBasis.class !== spec.class ||
    !Array.isArray(spec.argvBasis.tokens) ||
    !spec.argvBasis.tokens.every((token) => typeof token === "string" && !token.includes("\0")) ||
    spec.argvBasis.digest !==
      createHash("sha256").update(JSON.stringify(spec.argvBasis.tokens)).digest("hex") ||
    (spec.argvBasis.tokens.some((token) => reserved.test(token)) && !isImageFitBasis(spec.class, spec.argvBasis.tokens))
  )
    throw fail("MIRA_AUXILIARY_PROCESS_INVALID");
  if (spec.ownedFiles.length !== roles[spec.class].length)
    throw fail("MIRA_AUXILIARY_PROCESS_INVALID");
  for (let index = 0; index < roles[spec.class].length; index += 1)
    assertFile(spec.ownedFiles[index], roles[spec.class][index]);
}

// The only U13 owner. app is a fixed AppProcess-private adapter, not a generic spawn surface.
export function createAuxiliaryProcessOwner({
  app,
  assertIncarnation = () => {},
  parentSignal,
} = {}) {
  if (!app || typeof app.launchAuxiliary !== "function" || typeof assertIncarnation !== "function")
    throw fail("MIRA_AUXILIARY_PROCESS_INVALID");
  const records = new Set();
  let retiring = false,
    debt;
  async function start(spec, signal) {
    if (
      retiring ||
      debt ||
      [...records].some((record) => record.error) ||
      parentSignal?.aborted ||
      signal?.aborted
    )
      throw fail("MIRA_AUXILIARY_PROCESS_INVALID");
    assertIncarnation();
    assertSpec(app, spec);
    const controller = new AbortController();
    const joined = AbortSignal.any([
      controller.signal,
      ...(parentSignal ? [parentSignal] : []),
      ...(signal ? [signal] : []),
    ]);
    let resolveSettled, rejectSettled, resolvePhysical, timer, rejectAdmission;
    const record = {
      controller,
      files: spec.ownedFiles,
      settled: new Promise((resolve, reject) => {
        resolveSettled = resolve;
        rejectSettled = reject;
      }),
    };
    const admission = new Promise((_, reject) => {
      rejectAdmission = reject;
    });
    admission.catch(() => {});
    const physical = new Promise((resolve) => {
      resolvePhysical = resolve;
    });
    record.quiescence = Promise.race([physical, admission]);
    record.quiescence.catch(() => {});
    const report = (error) => {
      if (!record.error) {
        record.failedAfterAbort = joined.aborted;
        record.error = new AggregateError([error], error.message);
        if (error.code) record.error.code = error.code;
        Object.defineProperty(record.error, "physicalSettlement", { value: physical });
        rejectSettled(record.error);
      } else if (error !== record.error) {
        (record.error.cleanupErrors ??= []).push(error);
      }
      return record.error;
    };
    const retainDebt = (error) => {
      const cleanup =
        error.code === "MIRA_AUXILIARY_PROCESS_CLEANUP_DEBT"
          ? error
          : Object.assign(new AggregateError([error], "MIRA_AUXILIARY_PROCESS_CLEANUP_DEBT"), {
              code: "MIRA_AUXILIARY_PROCESS_CLEANUP_DEBT",
            });
      debt ??= cleanup;
      clearTimeout(timer);
      rejectAdmission(report(cleanup));
    };
    const arm = () => {
      if (!timer)
        timer = setTimeout(() => retainDebt(fail("MIRA_AUXILIARY_PROCESS_CLEANUP_DEBT")), 15000);
    };
    record.settled.catch(() => {});
    records.add(record);
    joined.addEventListener("abort", arm, { once: true });
    let released = false;
    const finish = async (settlement, error, proof = Promise.resolve()) => {
      if (error) {
        report(error);
        arm();
        if (error.code === "MIRA_AUXILIARY_PROCESS_CLEANUP_DEBT") retainDebt(error);
      }
      if (!proof) {
        retainDebt(error);
        return;
      }
      try {
        await proof;
      } catch (cleanup) {
        retainDebt(cleanup);
        return;
      }
      if (released) return;
      released = true;
      // Schedule each callback separately so one synchronous throw cannot skip its siblings.
      const outcomes = await Promise.allSettled(
        spec.ownedFiles.map((file) => Promise.resolve().then(() => file.release())),
      );
      const failures = outcomes
        .filter(({ status }) => status === "rejected")
        .map(({ reason }) => reason);
      clearTimeout(timer);
      joined.removeEventListener("abort", arm);
      if (failures.length) {
        retainDebt(
          new AggregateError(
            error ? [error, ...failures] : failures,
            "MIRA_AUXILIARY_PROCESS_CLEANUP_DEBT",
          ),
        );
        return;
      }
      if (error?.message === "MIRA_AUXILIARY_PROCESS_CLEANUP_DEBT") retainDebt(error);
      records.delete(record);
      resolvePhysical();
      if (!error) resolveSettled(settlement);
    };
    const launched = Promise.resolve().then(() => app.launchAuxiliary(spec, joined));
    const ready = launched.then(
      (result) => {
        if (!result || !result.settled || typeof result.retire !== "function") {
          const error = fail("MIRA_AUXILIARY_PROCESS_INVALID");
          retainDebt(error);
          throw record.error;
        }
        Promise.resolve(result.settled)
          .then(
            (settlement) => finish(settlement),
            (error) => finish(undefined, error, error.physicalSettlement ?? null),
          )
          .catch(retainDebt);
        const health = result.health
          ? Promise.resolve(result.health).catch((error) => {
              report(error);
              arm();
              throw record.error;
            })
          : null;
        health?.catch(() => {});
        return Object.freeze({
          ...result,
          health,
          settled: record.settled,
          ...(typeof result.observeMemory === "function" ? {
            async observeMemory(...args) {
              try { return await result.observeMemory(...args); }
              catch (error) {
                // Preserve the producer identity through this ownership
                // facade, joining its complete physical settlement.
                if (error?.code === "MIRA_AUXILIARY_MEMORY_ENDED" && error.physicalSettlement === result.settled) {
                  // Health can reject when retirement closes the port before
                  // its announcement. That rejection is not a physical join.
                  const joinStop = async () => {
                    await record.quiescence;
                    const failure = record.error;
                    if (!failure) return;
                    const causes = [...failure.errors, ...(failure.cleanupErrors ?? [])];
                    if (!record.failedAfterAbort || !causes.every(cause =>
                      cause.code === "MIRA_AUXILIARY_PORT_INVALID" && !cause.cleanupErrors?.length)) throw failure;
                  };
                  throw Object.assign(new Error(error.message), { code: error.code, physicalSettlement: record.settled,
                    ...(joined.aborted && spec.class === "embedding" ? { joinStop } : {}) });
                }
                throw error;
              }
            },
          } : {}),
          retire() {
            controller.abort(fail("MIRA_AUXILIARY_PROCESS_ABORTED"));
            try {
              result.retire();
            } catch (error) {
              retainDebt(error);
            }
          },
        });
      },
      async (error) => {
        // Only a predispatch rejection has no physical proof attached by the private launcher.
        await finish(undefined, error, error.physicalSettlement ?? Promise.resolve());
        throw record.error;
      },
    );
    const observedReady = ready.catch((error) => {
      if (error !== record.error) retainDebt(error);
      throw record.error;
    });
    if (joined.aborted) arm();
    return Promise.race([observedReady, admission]);
  }
  function beginRetire() {
    retiring = true;
    for (const { controller } of records) controller.abort(fail("MIRA_AUXILIARY_PROCESS_ABORTED"));
  }
  async function quiesce() {
    beginRetire();
    const outcomes = await Promise.allSettled([...records].map(({ quiescence }) => quiescence));
    const failures = outcomes
      .filter(({ status }) => status === "rejected")
      .map(({ reason }) => reason);
    if (debt && !failures.includes(debt)) failures.push(debt);
    if (failures.length) throw new AggregateError(failures, "MIRA_AUXILIARY_PROCESS_CLEANUP_DEBT");
  }
  return Object.freeze({ start, beginRetire, quiesce });
}

export function runAuxiliaryProcess() {
  throw fail("MIRA_AUXILIARY_PROCESS_RETIRED");
}
