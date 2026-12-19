import { isDeepStrictEqual } from "node:util";

const fail = () => { throw new Error("MIRACLE_CANDIDATE_INVALID"); };
const abort = (signal) => signal?.throwIfAborted();
const freeze = (value) => {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
};
function inspect(value, depth = 0) {
  if (depth > 32) fail();
  if (typeof value === "string") {
    if (!value.length || [...value].length > 2048) fail();
  } else if (typeof value === "number") {
    if (!Number.isFinite(value)) fail();
  } else if (value !== null && typeof value === "object") {
    if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) fail();
    for (const child of Object.values(value)) inspect(child, depth + 1);
  } else if (value !== null && typeof value !== "boolean") fail();
}

// validateToolArguments is the public Pi export; never pass raw vendor errors onward.
export function createCandidateValidator({ parameters, validateToolArguments }) {
  if (!parameters || typeof validateToolArguments !== "function") throw new TypeError("MIRACLE_SCHEMA_DEPENDENCY_INVALID");
  const tool = Object.freeze({ name: "mira_context_snapshot", description: "Return derived historical continuity data", parameters });
  return Object.freeze({
    tool,
    validate({ candidate, resolveEvidence, signal }) {
      abort(signal);
      if (typeof resolveEvidence !== "function") fail();
      let copy;
      try {
        inspect(candidate);
        const encoded = JSON.stringify(candidate);
        if (Buffer.byteLength(encoded, "utf8") > 65536) fail();
        copy = JSON.parse(encoded);
        if (!isDeepStrictEqual(copy, candidate)) fail();
        const validated = validateToolArguments(tool, { type: "toolCall", id: "miracle-validation", name: tool.name, arguments: copy });
        // Pi may coerce. This strict product schema does not accept repaired types.
        if (!isDeepStrictEqual(validated, copy)) fail();
      } catch { abort(signal); fail(); }
      const diagnostics = { invalidEvidenceReferences: 0, demotedFacts: 0 };
      const state = copy.canonicalState;
      const eligible = (id) => {
        abort(signal);
        const role = resolveEvidence(id);
        return role === "user" || role === "assistant";
      };
      for (const [section, values] of Object.entries(state)) {
        const items = section === "objective" ? (values ? [values] : []) : values;
        for (const item of items) if (Array.isArray(item.evidenceEntryIds)) {
          item.evidenceEntryIds = item.evidenceEntryIds.filter((id) => {
            if (eligible(id)) return true;
            diagnostics.invalidEvidenceReferences++;
            return false;
          });
        }
      }
      const supported = [];
      for (const fact of state.verifiedFacts) {
        if (fact.evidenceEntryIds.length) supported.push(fact);
        else {
          if (state.workingHypotheses.length >= 24) fail();
          state.workingHypotheses.push({ text: fact.text, status: "open", confidence: "low", evidenceEntryIds: [] });
          diagnostics.demotedFacts++;
        }
      }
      state.verifiedFacts = supported;
      for (const action of state.nextActions) for (const ref of action.blockedBy) {
        const match = /^\/unresolvedQuestions\/(0|[1-9][0-9]?)$/.exec(ref);
        if (!match || Number(match[1]) >= state.unresolvedQuestions.length) fail();
      }
      // Derived changes can increase serialized size (fact -> hypothesis).
      if (Buffer.byteLength(JSON.stringify(copy), "utf8") > 65536) fail();
      abort(signal);
      return freeze({ ...copy, diagnostics });
    },
  });
}
