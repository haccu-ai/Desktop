import { contextExtensionArgs, scalingBlock } from "./context-extension.mjs";
import { needsMappedWeights } from "./gpu-facts.mjs";
import { projectorTarget } from "./projector-fit.mjs";
import { createHash } from "node:crypto";

const MiB = 1024 ** 2;
const UINT32_MAX = 0xffffffff;
const invalid = (code = "PHASE3_CYCLE_B_FIT_OUTPUT_INVALID") => { throw new Error(code); };
const integer = (value, minimum = 0) => Number.isSafeInteger(value) && value >= minimum;

const nativeBasis = microbatch => Object.freeze(["--parallel", "1", "--batch-size", "2048", "--ubatch-size", microbatch, "--flash-attn", "auto", "--split-mode", "layer", "--main-gpu", "0"]);

export const CP_BASIS_ARGS = nativeBasis("512");
// Large prompt batches can stall the D3D12 bridge. Keep the context and
// placement under llama.cpp control; only change its physical batch size.
const bridgeBasis = nativeBasis("128");
export const cpBasisArgs = (devices, ids) =>
  devices.some(device => ids.includes(device.id) && needsMappedWeights(device)) ? bridgeBasis : CP_BASIS_ARGS;

function coreEnd(fitArgs) {
  if (!Array.isArray(fitArgs) || fitArgs[0] !== "--ctx-size" || !/^[1-9][0-9]*$/.test(fitArgs[1] || "") || fitArgs[2] !== "--n-gpu-layers" || !/^(?:-1|0|[1-9][0-9]*)$/.test(fitArgs[3] || "")) invalid("PHASE3_CYCLE_B_SELECTION_INVALID");
  let index = 4;
  for (const flag of ["--tensor-split", "--override-tensor"]) if (fitArgs[index] === flag) {
    if (typeof fitArgs[index + 1] !== "string" || !fitArgs[index + 1]) invalid("PHASE3_CYCLE_B_SELECTION_INVALID");
    index += 2;
  }
  return index;
}

export function parseStoredBasis(fitArgs) {
  let index = coreEnd(fitArgs);
  if (index === fitArgs.length) return "LEGACY";
  const scaling = fitArgs[index] === "--rope-scaling" ? scalingBlock(Number(fitArgs[1])) : [];
  if (!scaling.every((value, offset) => fitArgs[index + offset] === value)) invalid("PHASE3_CYCLE_B_SELECTION_INVALID");
  index += scaling.length;
  if ([CP_BASIS_ARGS, bridgeBasis].some(basis => fitArgs.length === index + basis.length && basis.every((value, offset) => fitArgs[index + offset] === value))) return "CP";
  invalid("PHASE3_CYCLE_B_SELECTION_INVALID");
}

// A changed physical batch can leave the vendor placement digest identical.
// For a blocked restore only an exact upgrade to the selected bridge basis
// may justify ordinary re-admission. Never edit or replay the old receipt.
export function needsBasisRefit(saved, fittedArgs) {
  if (!saved.recovery || !saved.fitArgs?.includes("--ubatch-size")) return false;
  const basis = cpBasisArgs(saved.recovery.devices, saved.devices);
  if (!fittedArgs) return saved.fitArgs[saved.fitArgs.indexOf("--ubatch-size") + 1] !== basis[basis.indexOf("--ubatch-size") + 1];
  const old = saved.fitArgs.slice(-basis.length);
  return basis === bridgeBasis && CP_BASIS_ARGS.every((arg, i) => old[i] === arg) &&
    JSON.stringify(fittedArgs) === JSON.stringify([...saved.fitArgs.slice(0, -basis.length), ...basis]);
}

export function parseNativeFitOutput(rawStdout, { requestedContext, effectiveMinimum, selectedDeviceCount } = {}) {
  if (!Buffer.isBuffer(rawStdout) || !integer(requestedContext, 1) || !integer(effectiveMinimum, 1) || effectiveMinimum > requestedContext || !integer(selectedDeviceCount)) invalid();
  const fitOutputDigest = createHash("sha256").update(rawStdout).digest("hex");
  let output; try { output = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(rawStdout); } catch { invalid(); }
  const match = /^-c ([1-9][0-9]*) -ngl (-1|0|[1-9][0-9]*)(?: -ts ((?:0|[1-9][0-9]*)(?:,(?:0|[1-9][0-9]*))*))?(?: -ot "([^"\r\n\0]+)")?\n$/.exec(output);
  if (!match || output.includes("\0") || output.includes("\r")) invalid();
  const context = Number(match[1]), gpuLayers = Number(match[2]), tensorSplit = match[3], overrideTensor = match[4];
  if (!integer(context, 1) || context > UINT32_MAX || !Number.isSafeInteger(gpuLayers) || gpuLayers > 0x7fffffff || context < effectiveMinimum || context > requestedContext) invalid();
  if (tensorSplit !== undefined) {
    const values = tensorSplit.split(",");
    if (values.length < 2 || values.length > selectedDeviceCount || !values.every((value) => integer(Number(value)) && Number(value) <= UINT32_MAX)) invalid();
  }
  if (overrideTensor !== undefined && !overrideTensor.split(",").every((pair) => /^[^\s",=]+=[^\s",=]+$/.test(pair))) invalid();
  const fitArgs = ["--ctx-size", String(context), "--n-gpu-layers", String(gpuLayers)];
  if (tensorSplit !== undefined) fitArgs.push("--tensor-split", tensorSplit);
  if (overrideTensor !== undefined) fitArgs.push("--override-tensor", overrideTensor);
  return Object.freeze({ context, gpuLayers, ...(tensorSplit === undefined ? {} : { tensorSplit }), ...(overrideTensor === undefined ? {} : { overrideTensor }), fitArgs: Object.freeze(fitArgs), fitOutputDigest });
}

export function buildNativeArguments({ facts, devices, selectedDeviceIds, budgets, projector, mode, context, fitted = {} }) {
  if (!["AUTO", "EXACT", "MEASURE"].includes(mode) || !integer(context, 1) || context > UINT32_MAX || typeof facts?.canonicalFile !== "string" || !facts.canonicalFile || facts.canonicalFile.includes("\0")) invalid("PHASE3_CYCLE_B_FIT_ARGUMENTS_INVALID");
  const selected = selectedDeviceIds.map((id) => devices.find((device) => device.id === id));
  if (selected.some((device) => !device || typeof device.name !== "string" || !device.name) || new Set(selected.map((device) => device.name)).size !== selected.length) invalid("gpu_environment_changed");
  const fixed = mode === "AUTO" ? fitted.floor : context;
  if (!integer(fixed, 1) || fixed > UINT32_MAX) invalid("PHASE3_CYCLE_B_FIT_ARGUMENTS_INVALID");
  const margin = projectorTarget(projector, selected, (budgets?.ram?.totalBytes || 0) - (budgets?.host || 0));
  const target = margin === null ? [] : ["--fit-target", margin];
  const args = ["--model", facts.canonicalFile, "--offline", "--fit", "on", "--ctx-size", String(mode === "AUTO" ? 0 : context), "--fit-ctx", String(fixed), "--cache-type-k", "q8_0", "--cache-type-v", "q8_0", "--device", selected.length ? selected.map((device) => device.name).join(",") : "none", ...target, ...(mode === "AUTO" ? [] : contextExtensionArgs(facts, context)), ...cpBasisArgs(devices, selectedDeviceIds)];
  if (mode === "MEASURE") {
    if (!Number.isSafeInteger(fitted.gpuLayers)) invalid("PHASE3_CYCLE_B_FIT_ARGUMENTS_INVALID");
    args.push("--fit-print", "on", "--n-gpu-layers", String(fitted.gpuLayers));
    if (fitted.tensorSplit !== undefined) args.push("--tensor-split", fitted.tensorSplit);
    if (fitted.overrideTensor !== undefined) args.push("--override-tensor", fitted.overrideTensor);
  }
  return Object.freeze(args);
}

export function parseNativeMemoryEstimate(raw, names) {
  if (!Buffer.isBuffer(raw) || !Array.isArray(names) || new Set(names).size !== names.length || names.some((name) => typeof name !== "string" || !name || name === "Host")) invalid("PHASE3_CYCLE_B_MEMORY_ESTIMATE_INVALID");
  let text; try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw); } catch { invalid("PHASE3_CYCLE_B_MEMORY_ESTIMATE_INVALID"); }
  if (text.includes("\ufeff") || text.includes("\0") || text.includes("\r") || !text.endsWith("\n")) invalid("PHASE3_CYCLE_B_MEMORY_ESTIMATE_INVALID");
  const lines = text.slice(0, -1).split("\n"), expected = [...names, "Host"];
  if (lines.length !== expected.length) invalid("PHASE3_CYCLE_B_MEMORY_ESTIMATE_INVALID");
  return Object.freeze(lines.map((line, index) => {
    const prefix = `${expected[index]} `;
    if (!line.startsWith(prefix)) invalid("PHASE3_CYCLE_B_MEMORY_ESTIMATE_INVALID");
    const match = /^(0|[1-9][0-9]*) (0|[1-9][0-9]*) (0|[1-9][0-9]*) $/.exec(line.slice(prefix.length));
    if (!match) invalid("PHASE3_CYCLE_B_MEMORY_ESTIMATE_INVALID");
    const values = match.slice(1).map(Number), sum = values.reduce((total, value) => total + value, 0);
    if (!values.every((value) => integer(value)) || !integer(sum) || (sum + 3) * MiB > Number.MAX_SAFE_INTEGER) invalid("PHASE3_CYCLE_B_MEMORY_ESTIMATE_INVALID");
    return Object.freeze({ name: expected[index], modelMiB: values[0], contextMiB: values[1], computeMiB: values[2], upperBytes: (sum + 3) * MiB });
  }));
}

export function fitsBudgets(rows, budgets) {
  if (!Array.isArray(rows) || !budgets) invalid("PHASE3_CYCLE_B_MEMORY_ESTIMATE_INVALID");
  // ggml reports integrated GPU allocations separately, but they consume host RAM.
  let host = 0;
  for (const row of rows) {
    if (row.name === "Host") host += row.upperBytes;
    else {
      const gpu = budgets.gpus.get(row.name);
      if (!gpu || !(row.upperBytes <= gpu.budget)) return false;
      if (gpu.shared) host += row.upperBytes;
    }
  }
  return host <= budgets.host;
}
