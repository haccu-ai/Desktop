// T07 — pinned Pi result/error propagation and the session-scoped controlled
// tool factory.
//
// Pi accepts isError from execute and permits its public tool_result hook
// to override it. MIRA finalizes the reserved outcome in that hook
// (AgentSession delegates its afterToolCall to this hook). The factory
// registers the admitted T09 execute callbacks and exactly one tool_result
// handler for that session binding (T08: once per binding, never re-
// registered on continuation). Each execute awaits its T04-validated result
// cell through the C-R15 registry — no effect dispatch occurs here — captures
// the immutable reserved record and keeps it in the per-session
// pending-finalization map until the public result hook consumes it exactly
// once. The hook returns the retained canonical outcome and must never throw:
// the vendor runner catches handler errors, so throwing is not a reliable way
// to prevent a false successful result.
import { createHash } from "node:crypto";
import { canonicalizeRfc8785 } from "./browser-path.mjs";

const fail = (code, status) => Object.assign(new Error(code), { code, status });
const sha256 = (value) => createHash("sha256").update(value, "utf8").digest("hex");
const IDENTITY_LOST_TEXT = "MIRA_TOOL_RESULT_IDENTITY_LOST";

export function createToolExtension({ handoff, definitions, deferred, ref, markIdentityLost, isCancelling = () => false }) {
  const invalid = fail("MIRA_TOOL_EXTENSION_INVALID", 503);
  if (!handoff || typeof handoff.waitForToolResult !== "function" || typeof handoff.resolveLiveRun !== "function") throw invalid;
  if (!Array.isArray(definitions) || typeof ref !== "function" || typeof markIdentityLost !== "function" || typeof isCancelling !== "function") throw invalid;
  for (const def of definitions)
    if (!def || typeof def.name !== "string" || !def.name
      || !def.description || typeof def.description !== "string"
      || !def.parameters || typeof def.parameters !== "object" || Array.isArray(def.parameters)) throw invalid;
  const controlledNames = new Set(definitions.map((def) => def.name));
  // T13 claim-integrity residual: the reserved argumentsDigest is the RFC8785
  // digest of the admitted ordinary arguments; the event input digest must
  // match it exactly (the public validator probe made them identical).
  const digest = (value) => sha256(canonicalizeRfc8785(value));

  // The returned function is the session-scoped extension: invoked exactly
  // once for that session binding by the product-session composition.
  return (pi) => {
    // toolCallId -> reserved record. The entry remains through callback
    // return until the public result hook consumes it; session disposal clears
    // it only after its active callbacks/hooks settle (the map is
    // session-scoped and never cleared early).
    const pendingFinalization = new Map();
    const identityLostResult = () => Object.freeze({
      content: Object.freeze([{ type: "text", text: IDENTITY_LOST_TEXT }]),
      details: Object.freeze({ provenance: "mira", effectVerified: false }),
      isError: true,
    });
    const identityLost = (toolName) => {
      try { markIdentityLost(Object.assign(new Error(IDENTITY_LOST_TEXT), { code: IDENTITY_LOST_TEXT, toolName })); }
      catch { /* retained by the owning cleanup report */ }
      return identityLostResult();
    };
    for (const def of definitions) {
      pi.registerTool({
        name: def.name,
        ...(deferred?.includes(def.name) ? {exposure:"deferred"} : {}),
        label: typeof def.title === "string" && def.title ? def.title : def.name,
        description: def.description,
        parameters: def.parameters,
        async execute(toolCallId, params, signal) {
          const runRef = ref();
          // Awaits the T04-validated result cell (early-result cells resolve
          // immediately; pre-publish calls retain a bounded provisional
          // callback). Resolves with the retained canonical outcome plus the
          // exact call identity.
          let result;
          try { result = await handoff.waitForToolResult(runRef, { piCallId: toolCallId, name: def.name, arguments: params }, signal); }
          catch (cause) {
            // Pi emits tool_result for a thrown execute as well. Preserve the
            // exact cancelled call so that hook does not mistake an owned
            // abort, before any result was reserved, for lost result identity.
            if ((signal?.aborted || isCancelling()) && ["MIRA_TOOL_HANDOFF_ABORTED", "MIRA_TOOL_HANDOFF_CANCELLED"].includes(cause?.code)) {
              pendingFinalization.set(toolCallId, Object.freeze({ cancelled: true,
                toolName: def.name, argumentsDigest: digest(params), code: cause.code }));
            }
            throw cause;
          }
          const call = result.call;
          const reserved = Object.freeze({
            turnId: runRef.turnId, groupId: call.groupId, ordinal: call.ordinal,
            toolCallId, toolName: def.name, argumentsDigest: call.canonicalArgumentsDigest,
            content: result.content, isError: result.isError, details: result.details,
          });
          pendingFinalization.set(toolCallId, reserved);
          // The hook below verifies the reservation before assigning its final error flag.
          return { content: reserved.content, details: reserved.details };
        },
      });
    }
    pi.on("tool_result", (event) => {
      try {
        if (!event || event.type !== "tool_result" || typeof event.toolCallId !== "string" || !event.toolCallId) return undefined;
        const reserved = pendingFinalization.get(event.toolCallId);
        // An unrelated tool outside this session's controlled projection
        // returns undefined; the hook never fabricates a result for it.
        if (!reserved && !controlledNames.has(event.toolName)) return undefined;
        // A projected call missing its reserved record is the explicit
        // invariant error, not a thrown-and-swallowed handler.
        if (!reserved) return identityLost(event.toolName);
        // Check toolCallId/toolName and the canonical event input digest
        // against the reserved record; do not trust event.details.
        const inputDigest = event.input && typeof event.input === "object" ? digest(event.input) : null;
        if (reserved.toolName !== event.toolName || inputDigest === null || inputDigest !== reserved.argumentsDigest) {
          pendingFinalization.delete(event.toolCallId);
          return identityLost(event.toolName);
        }
        if (reserved.cancelled) {
          pendingFinalization.delete(event.toolCallId);
          if (event.isError !== true) return identityLost(event.toolName);
          return { content: [{ type: "text", text: reserved.code }],
            details: { provenance: "mira", effectVerified: false }, isError: true };
        }
        handoff.resolveLiveRun(ref()); // R04-H: a stale/retired/rebound run rejects the reserved success
        pendingFinalization.delete(event.toolCallId); // exactly once
        return { content: reserved.content, details: reserved.details, isError: reserved.isError };
      } catch {
        // The handler itself must not throw.
        return identityLostResult();
      }
    });
  };
}
