import { isDeepStrictEqual } from "node:util";

const object = (value) => value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
const integer = (value) => Number.isSafeInteger(value) && value >= 0;
const text = (value) => typeof value === "string" && value.length > 0 && [...value].length <= 2048;
const keys = (value, required, optional = []) => object(value) && required.every((key) => Object.hasOwn(value, key)) && Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
const reasons = new Set(["constraint", "correction", "decision", "evidence", "tacit_signal", "exact_wording", "other"]);
const envelope = ["schemaVersion", "stateVersion", "sourceCompactionEntryId", "sourceFirstKeptEntryId", "sourcePreviousSnapshotEntryId", "reason", "timestamp", "canonicalState", "anchors"];

// Strict persisted-data validation: never apply candidate evidence repair/demotion.
export function createSnapshotDataValidator({ parameters, validateToolArguments }) {
  if (!parameters || typeof validateToolArguments !== "function") throw new TypeError("MIRACLE_SNAPSHOT_VALIDATOR_DEPENDENCY_INVALID");
  const tool = Object.freeze({ name: "mira_context_snapshot", description: "Validate persisted continuity state", parameters });
  return function validateSnapshotData(data) {
    try {
      if (!keys(data, envelope, ["usage", "generation", "validation"]) || data.schemaVersion !== 1 || !integer(data.stateVersion) || data.stateVersion === 0) return false;
      if (!text(data.sourceCompactionEntryId) || !text(data.sourceFirstKeptEntryId) || !(data.sourcePreviousSnapshotEntryId === null || text(data.sourcePreviousSnapshotEntryId))) return false;
      if (!["manual", "threshold", "overflow"].includes(data.reason) || !integer(data.timestamp)) return false;
      if (!Array.isArray(data.anchors) || data.anchors.length > 16000) return false;
      const ids = new Set(); let tokens = 0;
      for (const anchor of data.anchors) {
        if (!keys(anchor, ["entryId", "role", "reason", "priority", "contentHash", "estimatedTokens"])) return false;
        if (!text(anchor.entryId) || ids.has(anchor.entryId) || !["user", "assistant"].includes(anchor.role) || !reasons.has(anchor.reason)) return false;
        if (!Number.isInteger(anchor.priority) || anchor.priority < 1 || anchor.priority > 5 || typeof anchor.contentHash !== "string" || !/^[0-9a-f]{64}$/.test(anchor.contentHash)) return false;
        if (!integer(anchor.estimatedTokens) || anchor.estimatedTokens < 1 || anchor.estimatedTokens > 4000) return false;
        tokens += anchor.estimatedTokens; if (tokens > 16000) return false;
        ids.add(anchor.entryId);
      }
      if (Object.hasOwn(data, "usage")) {
        if (!keys(data.usage, ["input", "output", "cacheRead", "cacheWrite", "totalTokens"]) || !Object.values(data.usage).every(integer)) return false;
      }
      if (Object.hasOwn(data, "generation")) {
        if (!keys(data.generation, ["sessionGeneration", "targetIdentity"]) || !integer(data.generation.sessionGeneration) || !text(data.generation.targetIdentity)) return false;
      }
      if (Object.hasOwn(data, "validation")) {
        if (!keys(data.validation, ["invalidEvidenceReferences", "demotedFacts"]) || !Object.values(data.validation).every(integer)) return false;
      }
      const candidate = { canonicalState: data.canonicalState, anchorCandidates: [] };
      const encoded = JSON.stringify(candidate);
      if (Buffer.byteLength(encoded, "utf8") > 65536 || !isDeepStrictEqual(JSON.parse(encoded), candidate)) return false;
      const validated = validateToolArguments(tool, { type: "toolCall", name: tool.name, id: "miracle-persisted-validation", arguments: candidate });
      if (!isDeepStrictEqual(validated, candidate)) return false;
      const state = data.canonicalState;
      const bounded = (value) => {
        if (typeof value === "string") return text(value);
        if (Array.isArray(value)) return value.every(bounded);
        if (object(value)) return Object.values(value).every(bounded);
        return value === null || typeof value === "boolean" || integer(value);
      };
      if (!bounded(state) || state.verifiedFacts.some((item) => item.evidenceEntryIds.length === 0)) return false;
      for (const action of state.nextActions) for (const reference of action.blockedBy) {
        const match = /^\/unresolvedQuestions\/(0|[1-9][0-9]?)$/.exec(reference);
        if (!match || Number(match[1]) >= state.unresolvedQuestions.length) return false;
      }
      // Also reject undefined/symbol/non-JSON values in optional metadata/envelope.
      if (!isDeepStrictEqual(JSON.parse(JSON.stringify(data)), data)) return false;
      return true;
    } catch { return false; }
  };
}
