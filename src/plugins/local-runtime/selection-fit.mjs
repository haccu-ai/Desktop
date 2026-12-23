import { inspectCycleAModel } from "./model-facts.mjs";
import { readCycleADevices, readCycleATopologySupplement, readCycleAOwnedMemory } from "./gpu-facts.mjs";
import { assessCycleAResources } from "./profile-policy.mjs";
import { buildNativeArguments, parseNativeFitOutput } from "./context-native.mjs";

const legacyProfiles = Object.freeze({ quick: Object.freeze({ desired: 16384, minimum: 8192 }), everyday: Object.freeze({ desired: 65536, minimum: 32768 }), long: Object.freeze({ desired: 131072, minimum: 98304 }) });
const integer = (value, minimum = 0) => Number.isSafeInteger(value) && value >= minimum;

function selectedDevices(devices, ids) {
  if (!Array.isArray(devices) || !Array.isArray(ids) || ids.some((id) => typeof id !== "string") || new Set(ids).size !== ids.length) throw new Error("gpu_environment_changed");
  const selected = ids.map((id) => {
    const matches = devices.filter((device) => device.id === id);
    if (matches.length !== 1 || typeof matches[0].name !== "string" || !matches[0].name || !integer(matches[0].totalBytes, 1) || !integer(matches[0].freeBytes)) throw new Error("gpu_environment_changed");
    return matches[0];
  });
  if (new Set(selected.map((device) => device.name)).size !== selected.length) throw new Error("gpu_environment_changed");
  return selected;
}

export function buildCycleBFitArguments({ facts, profile, devices, selectedDeviceIds }) {
  const definition = legacyProfiles[profile];
  if (!definition || !integer(facts?.nativeContext, 1) || typeof facts.canonicalFile !== "string" || !facts.canonicalFile || facts.canonicalFile.includes("\0")) throw new Error("PHASE3_CYCLE_B_FIT_ARGUMENTS_INVALID");
  const selected = selectedDevices(devices, selectedDeviceIds);
  const requestedContext = Math.min(definition.desired, facts.nativeContext), effectiveMinimum = Math.min(definition.minimum, facts.nativeContext);
  const args = ["--model", facts.canonicalFile, "--fit", "on", "--ctx-size", String(requestedContext), "--fit-ctx", String(effectiveMinimum), "--cache-type-k", "q8_0", "--cache-type-v", "q8_0"];
  if (selected.length === 0) args.push("--device", "none");
  else args.push("--device", selected.map((device) => device.name).join(","));
  return Object.freeze({ args: Object.freeze(args), requestedContext, effectiveMinimum, selectedDeviceCount: selected.length });
}

export const parseCycleBFitOutput = parseNativeFitOutput;

export async function assertCycleBFitInputsCurrent({ facts, profile, devices, selectedDeviceIds, runFacts, payloadPid, signal, intent = { basis: "LEGACY" }, capacity, token, qualification, stage = "COHERENCE" } = {}) {
  if (intent?.basis === "CP") return capacity.recheck({ expectedProjector: intent.expectedProjector, qualification, facts, devices, selectedDeviceIds, context: intent.context, basis: "CP", stage, signal, token });
  const { sameLiveFileFacts } = await import("./selection-state.mjs");
  const freshFacts = await inspectCycleAModel(facts.canonicalFile, { runFacts, signal });
  if (!sameLiveFileFacts(freshFacts, facts)) throw new Error("PHASE3_CYCLE_A_FILE_DRIFT");
  const freshDevices = await readCycleADevices({ runFacts, signal });
  const before = selectedDevices(devices, selectedDeviceIds), after = selectedDevices(freshDevices, selectedDeviceIds);
  if (before.some((device, index) => device.name !== after[index].name || device.description !== after[index].description || device.totalBytes !== after[index].totalBytes)) throw new Error("gpu_environment_changed");
  const [topology, ownedMemory] = await Promise.all([
    readCycleATopologySupplement(freshDevices, { signal }),
    readCycleAOwnedMemory(freshDevices, { payloadPid: typeof payloadPid === "function" ? payloadPid() : payloadPid, signal })
  ]);
  const assessed = assessCycleAResources({ facts: freshFacts, devices: freshDevices, selectedDeviceIds, topologyFactor: topology.factor, ownedMemory });
  if (!assessed.practical) throw new Error("PHASE3_CYCLE_B_PROFILE_UNAVAILABLE");
  return Object.freeze({ facts: freshFacts, devices: freshDevices });
}

export async function fitCycleBSelection({ facts, profile, devices, selectedDeviceIds, runFit, runFacts, payloadPid, signal, intent = { basis: "LEGACY" }, capacity, token } = {}) {
  if (intent?.basis === "CP") return capacity.qualifyExact({ expectedProjector: intent.expectedProjector, reuseFit: intent.reuseFit, facts, devices, selectedDeviceIds, context: intent.context, stored: intent.stored === true, signal, token });
  const freshDevices = await readCycleADevices({ runFacts, signal });
  const before = selectedDevices(devices, selectedDeviceIds), selected = selectedDevices(freshDevices, selectedDeviceIds);
  if (before.some((device, index) => device.name !== selected[index].name || device.totalBytes !== selected[index].totalBytes)) throw new Error("gpu_environment_changed");
  if (capacity && token) await capacity.assertConfig({ token, signal });
  const request = buildCycleBFitArguments({ facts, profile, devices: freshDevices, selectedDeviceIds });
  const result = await runFit(request.args, { signal });
  const fitted = parseNativeFitOutput(Buffer.from(result.stdout), request);
  await assertCycleBFitInputsCurrent({ facts, profile, devices: freshDevices, selectedDeviceIds, runFacts, payloadPid, signal, intent });
  return Object.freeze({ ...fitted, stdout: Buffer.from(result.stdout), stderr: result.stderr, requestArgs: request.args });
}
