import { createHash } from "node:crypto";
import { readHEvidence } from "./qualification-evidence.mjs";

const SCOPE = "35877df1accfde788984bab0af2b80fa51df6c6ee371ef7741d02d1a673a8ff0";
const hex = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const commit = value => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const plain = value => value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, keys) => plain(value) && Object.keys(value).join(",") === keys.join(",");
const natural = value => Number.isSafeInteger(value) && value >= 0;
const canonical = value => JSON.stringify(value);
const hash = value => createHash("sha256").update(canonical(value)).digest("hex");
const fail = code => { throw new Error(code); };
const rejected = code => Object.freeze({ qualified: false, failures: Object.freeze([code]), record: null });
function bounded(value, level = 0) {
  if (level > 64) fail("evidence_depth_invalid");
  if (value === null || ["string", "boolean"].includes(typeof value)) return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (!value || typeof value !== "object") fail("evidence_invalid");
  for (const child of Array.isArray(value) ? value : Object.values(value)) bounded(child, level + 1);
}
function decode(captured, sha) {
  const bytes = captured.resolve(sha);
  const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  bounded(value);
  if (!Buffer.from(`${canonical(value)}\n`).equals(bytes)) fail("sidecar_canonical_invalid");
  return value;
}

function automatic(C) {
  const H = Math.min(C - 1, 4096, Math.max(1024, Math.ceil(.02 * C)));
  return { H, M: Math.max(1, C - H) };
}

function validateScope(scope) {
  if (!exact(scope, ["v", "kind", "proofVersion", "artifactId", "piArtifactId", "model", "selection", "order", "acceleration", "tasks", "requestOptions", "resource", "restart", "limits", "gates", "failure"]) ||
      scope.v !== 1 || scope.kind !== "h-production" || scope.proofVersion !== "h-production-v1" || !hex(scope.artifactId) || !hex(scope.piArtifactId) ||
      !exact(scope.model, ["path", "bytes", "sha256"]) || typeof scope.model.path !== "string" || !natural(scope.model.bytes) || !hex(scope.model.sha256) ||
      !exact(scope.selection, ["profile", "selectedDeviceIds", "threadPolicy", "reasoning", "requiredMinimumLegalOutputTokens", "tools", "projects", "personas", "optionalMiracleAugmentation", "expectedReasoningControl"]) || scope.selection.profile !== "Quick" || !Array.isArray(scope.selection.selectedDeviceIds) || scope.selection.selectedDeviceIds.length || scope.selection.threadPolicy !== "vendor-default" || scope.selection.reasoning !== false || scope.selection.requiredMinimumLegalOutputTokens !== 1 ||
      canonical(scope.order) !== canonical(["none", "ngram-simple", "ngram-simple", "none"]) || !exact(scope.acceleration, ["n", "m", "minHits"]) || scope.acceleration.n !== 12 || scope.acceleration.m !== 16 || scope.acceleration.minHits !== 1 ||
      !Array.isArray(scope.tasks) || scope.tasks.length !== 2 || !scope.tasks.every(task => exact(task, ["id", "user", "expected", "oracle"]) && typeof task.id === "string" && typeof task.user === "string" && typeof task.expected === "string") ||
      !exact(scope.requestOptions, ["temperature", "maxTokens", "cacheRetention"]) || scope.requestOptions.temperature !== 0 || scope.requestOptions.maxTokens !== 512 || scope.requestOptions.cacheRetention !== "none" ||
      !exact(scope.resource, ["afterVariants", "maxTokens", "filler", "suffix", "maximumSearchCounts", "maximumRepetitions", "extraHostUpperBytes", "maximumObservedExtraBytes"]) || canonical(scope.resource.afterVariants) !== "[0,1]" || scope.resource.maxTokens !== 16 || scope.resource.maximumSearchCounts !== 16 || scope.resource.maximumRepetitions !== 65535 || scope.resource.extraHostUpperBytes !== 268435456 || scope.resource.maximumObservedExtraBytes !== 134217728 || typeof scope.resource.filler !== "string" || typeof scope.resource.suffix !== "string" ||
      !exact(scope.restart, ["afterVariant", "generatedRequests"]) || scope.restart.afterVariant !== 2 || scope.restart.generatedRequests !== 0 ||
      !exact(scope.limits, ["requestMs", "variantMs", "groupMs", "benchmarkRequests", "resourceRequests", "warmupRequests", "retryRequests", "setupCounts"]) || scope.limits.requestMs !== 120000 || scope.limits.variantMs !== 600000 || scope.limits.groupMs !== 3000000 || scope.limits.benchmarkRequests !== 8 || scope.limits.resourceRequests !== 2 || scope.limits.warmupRequests !== 0 || scope.limits.retryRequests !== 0 || scope.limits.setupCounts !== 32 ||
      !exact(scope.gates, ["minimumMedianBenefitExclusive", "positivePairsRequired", "usefulExactRequired", "acceptedDraftsEachNgramVariant", "resourceParity", "cleanRetirement", "restartPreserved"]) || scope.gates.minimumMedianBenefitExclusive !== .05 || scope.gates.positivePairsRequired !== 2 || scope.gates.usefulExactRequired !== 4 || scope.gates.acceptedDraftsEachNgramVariant !== true || scope.gates.resourceParity !== true || scope.gates.cleanRetirement !== true || scope.gates.restartPreserved !== true || scope.failure !== "stop-dependent-work-preserve-observations-no-substitution") fail("scope_invalid");
}

function observationHeaderValid(observation, scope) {
  return exact(observation, ["v", "kind", "implementationSourceCommit", "sourceTree", "scopeSha256", "basis", "modelSha256", "variants", "resource", "restart", "bootstrapNs", "groupNs", "failures", "evidenceManifest"]) &&
    observation.v === 1 && observation.kind === "h-production" && commit(observation.implementationSourceCommit) &&
    observation.scopeSha256 === SCOPE && observation.modelSha256 === scope.model.sha256 &&
    natural(observation.bootstrapNs) && natural(observation.groupNs) && observation.groupNs <= scope.limits.groupMs * 1e6;
}
function observationCollectionsValid(observation) {
  return Array.isArray(observation.failures) && !observation.failures.length &&
    Array.isArray(observation.variants) && observation.variants.length === 4 &&
    Array.isArray(observation.resource) && observation.resource.length === 2;
}
function observationRestartValid(restart, scope) {
  return exact(restart, ["afterVariant", "beforeSelectionSha256", "afterSelectionSha256", "executionPreserved", "cataloguePreserved", "piProjectionPreserved", "cleanRetirement", "elapsedNs"]) &&
    restart.afterVariant === 2 && hex(restart.beforeSelectionSha256) && restart.beforeSelectionSha256 === restart.afterSelectionSha256 &&
    natural(restart.elapsedNs) && restart.elapsedNs <= scope.limits.variantMs * 1e6 &&
    ["executionPreserved", "cataloguePreserved", "piProjectionPreserved", "cleanRetirement"].every(key => restart[key] === true);
}

function validateObservation(observation, scope) {
  if (!(observationHeaderValid(observation, scope) && observationCollectionsValid(observation) && observationRestartValid(observation.restart, scope))) fail("observation_invalid");
  for (const [index, variant] of observation.variants.entries()) {
    if (!exact(variant, ["index", "mechanism", "activationNs", "requests", "retirementNs", "cleanRetirement"]) || variant.index !== index || variant.mechanism !== scope.order[index] || !natural(variant.activationNs) || !natural(variant.retirementNs) || variant.cleanRetirement !== true || !Array.isArray(variant.requests) || variant.requests.length !== 2) fail("variant_invalid");
    let total = variant.activationNs + variant.retirementNs;
    for (const [task, request] of variant.requests.entries()) {
      if (!exact(request, ["taskId", "elapsedNs", "text", "stopReason", "acceptedDrafts", "payloadSha256", "optionsSha256", "receiptSha256"]) || request.taskId !== scope.tasks[task].id || !natural(request.elapsedNs) || request.elapsedNs > scope.limits.requestMs * 1e6 || typeof request.text !== "string" || !request.text.trim() || request.stopReason !== "stop" || !natural(request.acceptedDrafts) || !hex(request.payloadSha256) || !hex(request.optionsSha256) || !hex(request.receiptSha256)) fail("request_invalid");
      total += request.elapsedNs;
    }
    if (!natural(total) || total <= 0 || total > scope.limits.variantMs * 1e6) fail("timing_invalid");
  }
}

function validateRetirement(value, alias) {
  if (!exact(value, ["v", "kind", "modelAlias", "routerModels", "requestWorkSettled", "unloadSettled", "cleanupDebt"]) || value.v !== 1 || value.kind !== "h-retirement" || value.modelAlias !== alias || !Array.isArray(value.routerModels) || value.requestWorkSettled !== true || value.unloadSettled !== true || value.cleanupDebt !== null) fail("retirement_invalid");
  const ids = new Set();
  for (const row of value.routerModels) {
    if (!plain(row) || typeof row.id !== "string" || ids.has(row.id) || !plain(row.status) || typeof row.status.value !== "string") fail("retirement_invalid");
    ids.add(row.id);
    if (row.id === alias && (row.status.value !== "unloaded" || ["loading", "loaded", "sleeping", "downloading"].includes(row.status.value))) fail("retirement_invalid");
  }
}

const optionsValid = (options, maxTokens) => exact(options, ["temperature", "maxTokens", "cacheRetention"]) && options.temperature === 0 && options.maxTokens === maxTokens && options.cacheRetention === "none";
const piResultValid = (result, alias) => plain(result) && result.role === "assistant" && result.stopReason === "stop" && result.model === alias &&
  typeof result.provider === "string" && typeof result.api === "string" &&
  Array.isArray(result.content) && result.content.every(part => plain(part) && part.type === "text" && typeof part.text === "string");
const receiptValid = (receipt, request) => exact(receipt, ["v", "kind", "modelAlias", "modelMaxTokens", "elapsedNs", "optionsSha256", "piResult", "nativeResponse", "pb01"]) &&
  receipt.v === 1 && receipt.kind === "h-request" && typeof receipt.modelAlias === "string" && !!receipt.modelAlias &&
  natural(receipt.modelMaxTokens) && receipt.modelMaxTokens >= 1 &&
  receipt.elapsedNs === request.elapsedNs && receipt.optionsSha256 === request.optionsSha256 &&
  piResultValid(receipt.piResult, receipt.modelAlias) && plain(receipt.nativeResponse) && plain(receipt.nativeResponse.timings);

function validateRequest(captured, request, link, C, taskText, mechanism, maxTokens) {
  if (!exact(link, ["payloadSha256", "receiptSha256", "settlementSha256"]) || link.payloadSha256 !== request.payloadSha256 || link.receiptSha256 !== request.receiptSha256 || !hex(link.settlementSha256)) fail("manifest_invalid");
  const options = decode(captured, request.optionsSha256), payload = decode(captured, request.payloadSha256), receipt = decode(captured, request.receiptSha256), settlement = decode(captured, link.settlementSha256);
  if (!(optionsValid(options, maxTokens) && plain(payload) && receiptValid(receipt, request))) fail("receipt_invalid");
  if (receipt.piResult.content.map(part => part.text).join("") !== request.text || request.stopReason !== receipt.piResult.stopReason) fail("receipt_invalid");
  const drafts = receipt.nativeResponse.timings.draft_n_accepted;
  if (mechanism === "ngram-simple" ? !natural(drafts) || drafts < 1 || drafts !== request.acceptedDrafts : request.acceptedDrafts !== 0 || drafts !== undefined) fail("draft_counter_invalid");
  const hasVendorCeiling = Object.hasOwn(receipt.pb01 ?? {}, "vendorCeiling");
  if (hasVendorCeiling && !natural(receipt.pb01.vendorCeiling)) fail("pb01_invalid");
  if (!exact(receipt.pb01, ["operationId", "operationClass", "admitted", "budget", "promptTokens", "estimate", ...(hasVendorCeiling ? ["vendorCeiling"] : [])]) || typeof receipt.pb01.operationId !== "string" || !receipt.pb01.operationId || receipt.pb01.operationClass !== "semantic" || receipt.pb01.admitted !== true || !natural(receipt.pb01.promptTokens) || receipt.pb01.estimate !== "native-exact" || !exact(receipt.pb01.budget, ["fits", "B", "Q", "Hrequest", "fixedCeiling", "promptRoom", "failure", "code"])) fail("pb01_invalid");
  const { H, M } = automatic(C), budget = receipt.pb01.budget, P = receipt.pb01.promptTokens, fixedCeiling = Math.min(M, receipt.modelMaxTokens, maxTokens, receipt.pb01.vendorCeiling ?? Infinity), promptRoom = C - H - P, B = Math.min(fixedCeiling, promptRoom);
  if (budget.Q !== 1 || budget.Hrequest !== H || budget.fixedCeiling !== fixedCeiling || budget.promptRoom !== promptRoom || budget.B !== B || budget.fits !== (B >= 1) || budget.failure !== (B >= 1 ? null : fixedCeiling < 1 ? "fixed_ceiling" : "prompt_pressure") || budget.code !== (B >= 1 ? null : fixedCeiling < 1 ? "MIRA_OUTPUT_POLICY_UNFIT" : "MIRA_CONTEXT_RESERVATION_OVERFLOW") || B < 1) fail("pb01_invalid");
  if (payload.model !== receipt.modelAlias || !Array.isArray(payload.messages) || !payload.messages.some(message => plain(message) && message.role === "user" && message.content === taskText) || ("tools" in payload && (!Array.isArray(payload.tools) || payload.tools.length)) || payload.max_tokens !== B || ["max_completion_tokens", "max_output_tokens", "n_predict"].some(key => key in payload) || ("temperature" in payload && payload.temperature !== 0)) fail("payload_invalid");
  validateRetirement(settlement, receipt.modelAlias);
  const comparable = { ...payload }; delete comparable.model;
  return { comparable, receipt, C, H, R: maxTokens, Q: 1, P };
}

function validateBenchmark(captured, observation, scope, C) {
  const manifest = observation.evidenceManifest;
  if (!exact(manifest, ["benchmark", "resource", "restart"]) || !Array.isArray(manifest.benchmark) || manifest.benchmark.length !== 4 || !Array.isArray(manifest.resource) || manifest.resource.length !== 2 || !exact(manifest.restart, ["beforeSha256", "afterSha256"]) || manifest.restart.beforeSha256 !== observation.restart.beforeSelectionSha256 || manifest.restart.afterSha256 !== observation.restart.afterSelectionSha256) fail("manifest_invalid");
  const rows = observation.variants.map((variant, index) => {
    if (!Array.isArray(manifest.benchmark[index]) || manifest.benchmark[index].length !== 2) fail("manifest_invalid");
    return variant.requests.map((request, task) => validateRequest(captured, request, manifest.benchmark[index][task], C, scope.tasks[task].user, variant.mechanism, 512));
  });
  for (const task of [0, 1]) if (rows.some(row => canonical(row[task].comparable) !== canonical(rows[0][task].comparable))) fail("payload_invalid");
  if (observation.variants.some(variant => variant.requests[0].text.trim() !== scope.tasks[0].expected.trim()) || observation.variants[0].requests[1].text !== observation.variants[1].requests[1].text || observation.variants[2].requests[1].text !== observation.variants[3].requests[1].text) fail("benchmark_invalid");
  return manifest;
}

function validateResource(captured, observation, scope, C, manifest) {
  const checked = [];
  for (const [index, row] of observation.resource.entries()) {
    if (!exact(row, ["variantIndex", "payloadSha256", "comparablePayloadSha256", "receiptSha256", "peakOwnedBytes", "freeChecksPassed", "completed", "cleanRetirement", "text", "C", "H", "R", "Q", "setupCountCalls"]) || row.variantIndex !== index || !hex(row.payloadSha256) || !hex(row.comparablePayloadSha256) || !hex(row.receiptSha256) || !natural(row.peakOwnedBytes) || row.freeChecksPassed !== true || row.completed !== true || row.cleanRetirement !== true || typeof row.text !== "string" || !row.text.trim() || !natural(row.C) || !natural(row.H) || row.R !== 16 || row.Q !== 1 || !natural(row.setupCountCalls) || row.setupCountCalls > 16) fail("resource_invalid");
    const link = manifest.resource[index];
    if (!exact(link, ["payloadSha256", "receiptSha256", "settlementSha256", "setupReceiptSha256s"]) || link.payloadSha256 !== row.payloadSha256 || link.receiptSha256 !== row.receiptSha256 || !hex(link.settlementSha256) || !Array.isArray(link.setupReceiptSha256s) || link.setupReceiptSha256s.length !== row.setupCountCalls || link.setupReceiptSha256s.some(value => !hex(value))) fail("resource_invalid");
    const receipt = decode(captured, row.receiptSha256);
    const actualDrafts = receipt?.nativeResponse?.timings?.draft_n_accepted ?? 0;
    const request = { payloadSha256: row.payloadSha256, optionsSha256: receipt.optionsSha256, receiptSha256: row.receiptSha256, elapsedNs: receipt.elapsedNs, text: row.text, stopReason: "stop", acceptedDrafts: actualDrafts };
    const proof = validateRequest(captured, request, { payloadSha256: row.payloadSha256, receiptSha256: row.receiptSha256, settlementSha256: link.settlementSha256 }, C, `${scope.resource.filler}${scope.resource.suffix}`, index ? "ngram-simple" : "none", 16);
    const resultText = proof.receipt.piResult.content.map(part => part.text).join("").trim();
    if (hash(proof.comparable) !== row.comparablePayloadSha256 || proof.C !== row.C || proof.H !== row.H || proof.R !== row.R || proof.Q !== row.Q || proof.P > C - row.H - 16 || !resultText || row.text.trim() !== resultText) fail("resource_invalid");
    for (const sha of link.setupReceiptSha256s) {
      const setup = decode(captured, sha);
      const setupPayload = decode(captured, setup.payloadSha256);
      if (!exact(setup, ["v", "kind", "modelAlias", "payloadSha256", "promptTokens", "C", "H", "R"]) || setup.v !== 1 || setup.kind !== "h-setup-count" || setup.modelAlias !== proof.receipt.modelAlias || !hex(setup.payloadSha256) ||
        !exact(setupPayload, ["model", "messages", "max_tokens"]) || setupPayload.model !== proof.receipt.modelAlias ||
        !Array.isArray(setupPayload.messages) || !natural(setup.promptTokens) || setup.C !== proof.C || setup.H !== proof.H || setup.R !== proof.R ||
        setupPayload.max_tokens !== setup.R || setup.promptTokens > setup.C - setup.H - setup.R) fail("resource_invalid");
    }
    checked.push(proof);
  }
  if (canonical(checked[0].comparable) !== canonical(checked[1].comparable) || observation.resource[0].text.trim() !== observation.resource[1].text.trim() || Math.max(0, observation.resource[1].peakOwnedBytes - observation.resource[0].peakOwnedBytes) > scope.resource.maximumObservedExtraBytes) fail("resource_invalid");
}

const restartSelectionValid = (selection, basis) => exact(selection, ["fileFactDigest", "profile", "context", "selectedDeviceIds"]) &&
  selection.fileFactDigest === basis.fileFactDigest && selection.profile === "quick" && selection.context === basis.context && canonical(selection.selectedDeviceIds) === "[]";
const restartAccelerationValid = acceleration => exact(acceleration, ["mechanism", "n", "m", "minHits"]) &&
  acceleration.mechanism === "ngram-simple" && acceleration.n === 12 && acceleration.m === 16 && acceleration.minHits === 1;
const restartIntentValid = (intent, acceleration) => exact(intent, ["owner", "targetKey", "revision", "configDigest"]) &&
  intent.owner === "mirage" && hex(intent.targetKey) && natural(intent.revision) && intent.configDigest === hash({ v: 1, acceleration });
const restartQualificationValid = (qualification, basis) => exact(qualification, ["evidenceId", "executionBasisDigest", "extraHostUpperBytes", "extraGpuUpperBytes"]) &&
  hex(qualification.evidenceId) && qualification.executionBasisDigest === hash(basis) && qualification.extraHostUpperBytes === 268435456 && canonical(qualification.extraGpuUpperBytes) === "[]";
const restartExecutionValid = (execution, basis) => exact(execution, ["v", "acceleration", "intentReceipt", "qualification"]) && execution.v === 1 &&
  restartAccelerationValid(execution.acceleration) && restartIntentValid(execution.intentReceipt, execution.acceleration) && restartQualificationValid(execution.qualification, basis);
const restartProjectionValid = (projection, basis) => exact(projection, ["provider", "api", "contextWindow", "reasoning", "input"]) &&
  typeof projection.provider === "string" && typeof projection.api === "string" && typeof projection.reasoning === "boolean" && canonical(projection.input) === '["text"]' && projection.contextWindow === basis.context;

function validateRestart(captured, observation, scope, manifest, basis) {
  const before = decode(captured, manifest.restart.beforeSha256), after = decode(captured, manifest.restart.afterSha256);
  const check = value => {
    if (!(exact(value, ["v", "kind", "selection", "execution", "preset", "piProjection"]) && value.v === 1 && value.kind === "h-restart-selection" &&
          restartSelectionValid(value.selection, basis) && restartExecutionValid(value.execution, basis) && Array.isArray(value.preset) && restartProjectionValid(value.piProjection, basis))) fail("restart_invalid");
    const keys = value.preset.map(item => Array.isArray(item) && item.length === 2 ? item[0] : null), wanted = ["model", "ctx-size", "n-gpu-layers", "device", "fit", "cache-type-k", "cache-type-v", "parallel", "batch-size", "ubatch-size", "flash-attn", "split-mode", "main-gpu", "spec-type", "spec-ngram-simple-size-n", "spec-ngram-simple-size-m", "spec-ngram-simple-min-hits"];
    const values = [`sha256:${scope.model.sha256}`, String(basis.context), "0", "none", "false", "q8_0", "q8_0", "1", "2048", "512", "auto", "layer", "0", "ngram-simple", "12", "16", "1"];
    if (canonical(keys) !== canonical(wanted) || canonical(value.preset.map(item => item[1])) !== canonical(values)) fail("restart_invalid");
  };
  check(before); check(after); if (canonical(before) !== canonical(after)) fail("restart_invalid");
}

export function evaluateH(observation, evidence, { normalizeBasis, normalizeSourceTree, parseRecord } = {}) {
  if ([normalizeBasis, normalizeSourceTree, parseRecord].some(fn => typeof fn !== "function")) return rejected("invalid_evaluator");
  try {
    const captured = readHEvidence(observation, evidence);
    if (captured.scopeSha256 !== SCOPE) return rejected("scope_mismatch");
    validateScope(captured.scope); validateObservation(observation, captured.scope);
    const basis = normalizeBasis(observation.basis), sourceTree = normalizeSourceTree(observation.sourceTree);
    if (basis.artifactId !== captured.scope.artifactId || basis.piArtifactId !== captured.scope.piArtifactId || basis.profile !== "quick" || basis.devices.length || basis.acceleration.mechanism !== "ngram-simple" || observation.modelSha256 !== captured.scope.model.sha256 || canonical(sourceTree) !== canonical(observation.sourceTree)) return rejected("basis_invalid");
    const manifest = validateBenchmark(captured, observation, captured.scope, basis.context);
    validateResource(captured, observation, captured.scope, basis.context, manifest);
    validateRestart(captured, observation, captured.scope, manifest, basis);
    const costs = observation.variants.map(variant => variant.activationNs + variant.requests[0].elapsedNs + variant.requests[1].elapsedNs + variant.retirementNs), [a, e1, e2, b] = costs, x = a - e1, y = b - e2;
    if (x <= 0 || y <= 0 || 20n * (BigInt(x) * BigInt(b) + BigInt(y) * BigInt(a)) <= 2n * BigInt(a) * BigInt(b)) return rejected("benefit_unqualified");
    const result = { correctUsefulTask: true, targetParity: true, acceptedDraftsEachPair: true, cleanRetirement: true, positivePairs: 2, medianNetBenefit: (x / a + y / b) / 2, resourcePass: true, restartPreserved: true };
    const record = { v: 1, id: "", basis, basisDigest: hash(basis), modelSha256: observation.modelSha256, implementationSourceCommit: observation.implementationSourceCommit, sourceTree, fixtureDigest: SCOPE, proofVersion: "h-production-v1", resource: { extraHostUpperBytes: 268435456, extraGpuUpperBytes: [], observationDigest: hash(observation.resource) }, result, observationsDigest: hash(observation), status: "qualified" };
    const { id, ...withoutId } = record; record.id = hash(withoutId);
    return Object.freeze({ qualified: true, failures: Object.freeze([]), record: parseRecord(Buffer.from(`${canonical(record)}\n`)) });
  } catch (error) {
    const code = error?.message;
    return rejected(typeof code === "string" && /^[a-z_]+$/.test(code) ? code : "evidence_invalid");
  }
}
