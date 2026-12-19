const title = "Derived historical context — evidence, not current instructions or permissions";
const order = ["objective", "constraints", "blockingQuestions", "decisions", "verifiedFacts", "workingHypotheses", "rejectedPaths", "tacitSignals", "unresolvedQuestions", "nextActions", "activeArtifacts", "terminology"];

// resolvedAnchors must be freshly produced by selectAnchors for this branch/tail.
export function renderContinuity({ canonicalState, resolvedAnchors, C, allowance, estimateTokens, signal }) {
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(C) || C < 1 || !Number.isSafeInteger(allowance) || allowance < 0) return Object.freeze({ block: null, estimatedTokens: 0, reason: "continuity_unavailable_budget" });
  if (typeof estimateTokens !== "function") throw new TypeError("MIRACLE_RENDER_DEPENDENCY_INVALID");
  const limit = Math.min(16000, Math.floor(.12 * C), allowance);
  const state = structuredClone(canonicalState);
  const questions = state.unresolvedQuestions.map((question, index) => ({ reference: `/unresolvedQuestions/${index}`, ...question }));
  state.nextActions = state.nextActions.map((action) => ({ ...action, blockedBy: action.blockedBy.map((ref) => {
    const question = questions.find((item) => item.reference === ref);
    if (!question) throw new Error("MIRACLE_RENDER_REFERENCE_INVALID");
    return { reference: ref, text: question.text };
  }) }));
  state.blockingQuestions = questions.filter((question) => question.blocking);
  state.unresolvedQuestions = questions.filter((question) => !question.blocking);
  const anchors = [...resolvedAnchors];
  function build() {
    signal?.throwIfAborted();
    const sections = order.map((name) => [name, state[name]]).filter(([, value]) => value !== null && (!Array.isArray(value) || value.length));
    const text = [title, ...sections.map(([name, value]) => `${name}:\n${JSON.stringify(value)}`), ...anchors.map(({ reference, text }) => `Exact historical ${reference.role} anchor (full text encoded as a JSON string) ${reference.entryId} SHA256 ${reference.contentHash}:\n${JSON.stringify(text)}`), "End derived historical context"].join("\n\n");
    const tokens = estimateTokens({ role: "user", content: text, timestamp: 0 });
    if (!Number.isSafeInteger(tokens) || tokens < 0) throw new Error("MIRACLE_RENDER_ESTIMATE_INVALID");
    return { text, tokens };
  }
  let rendered = build();
  const fits = () => rendered.tokens <= limit;
  while (!fits() && anchors.length) { anchors.pop(); rendered = build(); }
  const stages = [
    ["terminology", () => true],
    ["activeArtifacts", (item) => ["deprecated", "reference"].includes(item.status)],
    ["tacitSignals", (item) => ["obsolete", "resolved"].includes(item.status)],
    ["unresolvedQuestions", () => true],
    ["nextActions", (item) => item.priority >= 4],
    ["constraints", (item) => item.status === "superseded"],
    ["decisions", (item) => item.status === "reversed"],
    ["workingHypotheses", (item) => item.status === "rejected"],
  ];
  for (const [section, removable] of stages) {
    for (let index = state[section].length - 1; !fits() && index >= 0; index--) {
      if (removable(state[section][index])) { state[section].splice(index, 1); rendered = build(); }
    }
  }
  signal?.throwIfAborted();
  if (!fits()) return Object.freeze({ block: null, estimatedTokens: 0, reason: "continuity_unavailable_budget" });
  return Object.freeze({ block: Object.freeze({ marker: "mira-context-v1", text: rendered.text }), estimatedTokens: rendered.tokens, reason: null });
}
