// Translate the pinned llama.cpp UI's capabilities into Pi model metadata.
import { createHash } from "node:crypto";
import { detectThinkingSupport, REASONING_EFFORT_TOKENS, REASONING_EFFORT_LABELS, SOURCE_HASH as DETECTOR_SOURCE_SHA256 } from "./llama-reasoning.generated.mjs";

const QUALIFICATION_DEADLINE_MS = 150_000;

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
const fail = (code) => { throw Object.assign(new Error(code), { code }); };
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const boundedString = (value, limit) => typeof value === "string" && value.length > 0 && Buffer.byteLength(value, "utf8") <= limit;
function projectionPatch(mapped, levelMap, namedOff) {
  return Object.freeze({
    reasoning: true,
    thinkingLevelMap: levelMap,
    samplingParamsByThinkingLevel: mapped
      ? Object.fromEntries(Object.values(levelMap).filter(level => level && (level !== "off" || namedOff)).map(level => [level, { reasoning_effort: level === "off" ? "none" : level }]))
      : Object.fromEntries(
      Object.entries(REASONING_EFFORT_TOKENS).filter(([, tokens]) => tokens >= 0)
        .map(([level, tokens]) => [level, { thinking_budget_tokens: tokens }])
    ),
    compat: Object.freeze({
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsReasoningEffort: false,
      supportsUsageInStreaming: true,
      supportsStrictMode: false,
      maxTokensField: "max_tokens",
      thinkingFormat: "chat-template",
      chatTemplateKwargs: Object.freeze({ enable_thinking: { $var: "thinking.enabled" } }),
    }),
  });
}
const TERMINAL_STATES = new Set(["checking", "not_detected", "qualifying", "controllable", "limited", "unavailable"]);
const freezeRecord = (record) => Object.freeze({ ...record });

export function createLocalReasoningQualificationOwner() {
  let retiring = false;
  let pending = null;
  let current = null; // { routerModelId, projection } for the provider projection
  const cache = new Map(); // incarnation-local derived qualification results
  const setProjection = (routerModelId, projection) => {
    if (current && current.routerModelId !== routerModelId) fail("MIRA_REASONING_QUALIFICATION_STALE");
    current = projection ? { routerModelId, projection } : null;
  };
  const terminal = (key, record, state, reason, diagnostics, mapped = false, levelMap = null, namedOff = false) => {
    const value = freezeRecord({ state, reason, mapped, namedOff, ...(levelMap ? { levelMap: Object.freeze(levelMap) } : {}), diagnostics: freezeRecord({ ...diagnostics }), identity: freezeRecord({ ...record }) });
    cache.set(key, value);
    return value;
  };
  // Terminal path: final canonical projection, then the terminal refresh.
  // Refresh failure leaves the caller blocked; the gate never releases on a
  // stale provisional model. A late retired result is retained diagnostically
  // but never reinstalls current, publishes controllability or refreshes a
  // retired projection.
  const finish = async (options, value) => {
    if (retiring) return value;
    if (value.state === "controllable") setProjection(value.identity.routerModelId, projectionPatch(value.mapped, value.levelMap, value.namedOff));
    else setProjection(value.identity.routerModelId, null);
    options.assertCurrent();
    await options.refreshPi();
    return value;
  };
  const assertOptions = (options) => {
    if (retiring) fail("MIRA_REASONING_QUALIFICATION_RETIRED");
    if (pending) fail("MIRA_REASONING_QUALIFICATION_BUSY");
    if (!object(options)) fail("MIRA_REASONING_QUALIFICATION_INVALID");
    for (const key of ["incarnation", "routerModelId", "fileFactDigest", "qualifiedSelectionDigest", "llamaArtifactId", "piArtifactId"]) {
      if (!boundedString(options[key], 256)) fail("MIRA_REASONING_QUALIFICATION_IDENTITY_INVALID");
    }
    if (!Number.isSafeInteger(options.contextWindow) || options.contextWindow < 2
      || !Number.isSafeInteger(options.modelMaxTokens) || options.modelMaxTokens < 1
      || !boundedString(options.routerModelId, 256)) fail("MIRA_REASONING_QUALIFICATION_INVALID");
    for (const key of ["refreshPi", "assertCurrent"]) {
      if (typeof options[key] !== "function") fail("MIRA_REASONING_QUALIFICATION_INVALID");
    }
    if (!object(options.router) || typeof options.router.request !== "function") fail("MIRA_REASONING_QUALIFICATION_ROUTER_INVALID");
    if (!(options.signal instanceof AbortSignal)) fail("MIRA_REASONING_QUALIFICATION_INVALID");
  };
  // Public non-inference probes against the selected loaded target only
  // (autoload=false: capability inspection cannot start a different child).
  const readTargetProps = async (options, signal) => {
    options.assertCurrent(); signal.throwIfAborted();
    const response = await options.router.request(`/props?model=${encodeURIComponent(options.routerModelId)}&autoload=false`, { signal });
    if (!response.ok) fail("MIRA_REASONING_PROPS_UNAVAILABLE");
    const value = await response.json();
    if (!object(value) || !boundedString(value.chat_template, 1048576) || !object(value.chat_template_caps)) fail("MIRA_REASONING_PROPS_MALFORMED");
    if (value.chat_template_tool_use !== undefined && !boundedString(value.chat_template_tool_use, 1048576)) fail("MIRA_REASONING_PROPS_MALFORMED");
    signal.throwIfAborted();
    return value;
  };
  const prepare = async (options) => {
    assertOptions(options);
    const whole = new AbortController();
    const timer = setTimeout(() => whole.abort(), QUALIFICATION_DEADLINE_MS);
    const onOuter = () => whole.abort();
    options.signal.addEventListener("abort", onOuter, { once: true });
    // R03-B: the pending record carries its own settlement promise; retirement
    // keeps the identity until this full prepare/finally settlement and
    // quiesce() joins that real settlement.
    let resolveSettle;
    const settle = new Promise((resolve) => { resolveSettle = resolve; });
    pending = { routerModelId: options.routerModelId, abort: () => whole.abort(), settle };
    let record = null;
    let key = null;
    let diagnostics = { requests: [], applyTemplateRuns: 0, renderedDistinct: null, counts: 0, budgetOn: null };
    try {
      const props = await readTargetProps(options, whole.signal);
      const templateSha256 = sha256(props.chat_template);
      const toolTemplateSha256 = typeof props.chat_template_tool_use === "string" ? sha256(props.chat_template_tool_use) : null;
      record = {
        incarnation: options.incarnation,
        routerModelId: options.routerModelId,
        fileFactDigest: options.fileFactDigest,
        templateSha256,
        toolTemplateSha256,
        propsIdentity: sha256(canonicalize(props)),
        qualifiedSelectionDigest: options.qualifiedSelectionDigest,
        llamaArtifactId: options.llamaArtifactId,
        piArtifactId: options.piArtifactId,
        detectorSourceSha256: DETECTOR_SOURCE_SHA256,
      };
      key = sha256(canonicalize(record));
      const hit = cache.get(key);
      // R2 C1-F01 (R03-B): every terminal path awaits its own finish before
      // the finally settlement, so the pending record and its settle promise
      // outlive the terminal refresh and quiesce joins the real settlement.
      if (hit) return await finish(options, hit); // same unchanged live identity: reuse, no requests
      const declared = props.chat_template_caps.reasoning_effort_levels ?? [];
      if (!Array.isArray(declared)) fail("MIRA_REASONING_PROPS_MALFORMED");
      // llama.cpp calls Pi's Off level "none" on both props and the wire.
      const efforts = declared.filter(level => level === "none" ||
        (typeof level === "string" && level !== "off" && level !== "default" && Object.hasOwn(REASONING_EFFORT_LABELS, level)))
        .map(level => level === "none" ? "off" : level);
      if (declared.length && !efforts.length) fail("MIRA_REASONING_PROPS_MALFORMED");
      if (!efforts.length && !detectThinkingSupport(props.chat_template)) {
        return await finish(options, terminal(key, record, "not_detected", "MIRA_REASONING_DETECTOR_NEGATIVE", diagnostics));
      }
      const choices = new Set(efforts.length ? efforts : ["off", ...Object.keys(REASONING_EFFORT_TOKENS)]);
      const levelMap = Object.fromEntries(Object.keys(REASONING_EFFORT_LABELS)
        .filter(level => level !== "default").map(level => [level, choices.has(level) ? level : null]));
      return await finish(options, terminal(key, record, "controllable", null, diagnostics, efforts.length > 0, levelMap, efforts.includes("off")));
    } catch (error) {
      const aborted = whole.signal.aborted || options.signal.aborted;
      const reason = aborted
        ? (retiring || !options.signal.aborted ? "MIRA_REASONING_QUALIFICATION_DEADLINE" : "MIRA_REASONING_QUALIFICATION_CANCELLED")
        : (typeof error?.code === "string" ? error.code : "MIRA_REASONING_QUALIFICATION_UNAVAILABLE");
      // Missing/malformed/stale props (props stage) is unavailable; a
      // render/native failure after the identity is observed is limited with
      // no fabricated capability; cancellation leaves control unavailable.
      const value = record
        ? terminal(key, record, aborted ? "unavailable" : "limited", reason, diagnostics)
        : terminal(sha256(canonicalize({ incarnation: options.incarnation, routerModelId: options.routerModelId, fileFactDigest: options.fileFactDigest, templateSha256: null, toolTemplateSha256: null, propsIdentity: null, qualifiedSelectionDigest: options.qualifiedSelectionDigest, llamaArtifactId: options.llamaArtifactId, piArtifactId: options.piArtifactId, detectorSourceSha256: DETECTOR_SOURCE_SHA256 })), { incarnation: options.incarnation, routerModelId: options.routerModelId, fileFactDigest: options.fileFactDigest, templateSha256: null, toolTemplateSha256: null, propsIdentity: null, qualifiedSelectionDigest: options.qualifiedSelectionDigest, llamaArtifactId: options.llamaArtifactId, piArtifactId: options.piArtifactId, detectorSourceSha256: DETECTOR_SOURCE_SHA256 }, "unavailable", reason, diagnostics);
      try {
        return await finish(options, value);
      } catch {
        if (retiring) return value; // retirement discards; no final refresh required
        throw error;
      }
    } finally {
      clearTimeout(timer);
      options.signal.removeEventListener("abort", onOuter);
      pending = null;
      resolveSettle();
    }
  };
  // Provider projection consultation: the exact current public target's
  // qualified (or provisional) patch, otherwise the generic shape.
  const projection = (routerModelId) => (current && current.routerModelId === routerModelId ? current.projection : null);
  // Terminal record for the candidate, when the same identity was qualified.
  const capture = (record) => {
    if (!object(record) || !boundedString(record.routerModelId ?? "", 256)) return null;
    const identity = { incarnation: record.incarnation, routerModelId: record.routerModelId, fileFactDigest: record.fileFactDigest, templateSha256: record.templateSha256, toolTemplateSha256: record.toolTemplateSha256 ?? null, propsIdentity: record.propsIdentity ?? null, qualifiedSelectionDigest: record.qualifiedSelectionDigest, llamaArtifactId: record.llamaArtifactId, piArtifactId: record.piArtifactId, detectorSourceSha256: DETECTOR_SOURCE_SHA256 };
    const value = cache.get(sha256(canonicalize(identity)));
    if (!value || !TERMINAL_STATES.has(value.state) || value.state === "checking" || value.state === "qualifying") return null;
    return value;
  };
  // Retarget/unload: drop the current projection binding before the next
  // control publication. The derived cache is re-observed through fresh props.
  const invalidate = (routerModelId) => {
    if (typeof routerModelId !== "string" || !routerModelId) fail("MIRA_REASONING_QUALIFICATION_INVALID");
    if (current && current.routerModelId === routerModelId) current = null;
  };
  const beginRetire = () => {
    if (retiring) return;
    retiring = true;
    // R03-B: fence new prepare calls and abort the actual in-flight controller,
    // but keep the tracked pending identity/promise until its full settlement.
    if (pending?.abort) pending.abort();
    current = null;
    cache.clear();
  };
  const quiesce = async () => {
    let settle;
    while ((settle = pending?.settle)) await settle;
  };
  return Object.freeze({
    DETECTOR_SOURCE_SHA256,
    prepare,
    projection,
    capture,
    invalidate,
    beginRetire,
    quiesce,
  });
}

// Keep the vendor qualification inputs bound to the same terminal selection.
export function prepareSelectedReasoning(owner, { candidate, projected, artifacts, incarnationId,
  router, refreshPi, assertCurrent, signal }) {
  return owner.prepare({
    incarnation: incarnationId,
    routerModelId: candidate.routerId,
    fileFactDigest: candidate.fileFactDigest,
    qualifiedSelectionDigest: candidate.qualifiedSelectionDigest,
    llamaArtifactId: artifacts.llama.artifactId,
    piArtifactId: artifacts.pi.artifactId,
    contextWindow: candidate.context,
    modelMaxTokens: projected.maxTokens,
    router,
    refreshPi: refreshPi,
    assertCurrent,
    signal: signal,
  });
}
