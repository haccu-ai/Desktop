import { canonicalizeRfc8785 } from "./browser-path.mjs";

const incomplete = () => {
  throw Object.assign(new Error("This conversation history could not be confirmed. Start a new conversation to continue."), {
    code: "MIRA_HISTORY_REALIZATION_INCOMPLETE",
    status: 409,
  });
};

const semantic = entry => entry?.type === "message" && ["user", "assistant", "toolResult"].includes(entry.message?.role);
const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function requestedPrefix(manager, leafId) {
  const branch = manager.getBranch(leafId);
  if (!Array.isArray(branch)) incomplete();
  return branch.filter(semantic);
}

// This is deliberately a pure projection assembler.  The main module owns
// persistent metadata validation; this helper only selects one fully-covered
// compatible requested branch and never reads or writes manager state.
export function projectValidatedBranch({ manager, leafId, projections, correlations, throughBrowserAnchorId } = {}) {
  if (!manager || !Array.isArray(projections) || !Array.isArray(correlations)) incomplete();
  const messages = requestedPrefix(manager, leafId);
  const spans = projections.filter(projection => projection?.data).map(projection => Object.freeze({
    entryId: projection.entryId,
    cancelled: projection.data.outcome === "cancelled",
    own: Object.freeze([...projection.data.ownMessageIds]),
    basePiEntryId: projection.pending.basePiEntryId,
    replaces: projection.data.replaces,
    rows: Object.freeze(projection.data.rows.map(row => Object.freeze({
      ...row,
      projectionEntryId: projection.entryId,
      personaId: projection.pending.personaId,
    }))),
  }));
  const sameIdsAt = (ids, index) => ids.every((id, offset) => messages[index + offset]?.id === id);
  const appendSpan = (state, span) => {
    const rows = [...state.rows];
    if (span.replaces !== null) {
      const prior = rows.at(-1), first = span.rows[0];
      if (!prior || !first || prior.projectionEntryId !== span.replaces.projectionEntryId ||
        prior.id !== span.replaces.browserAnchorId ||
        prior.requestMessageSha256 !== span.replaces.previousRequestMessageSha256 ||
        first.id !== prior.id || first.parentId !== prior.parentId) incomplete();
      rows[rows.length - 1] = first;
      rows.push(...span.rows.slice(1));
    } else {
      if (span.rows.length && span.rows[0].parentId !== (rows.at(-1)?.id ?? null)) incomplete();
      rows.push(...span.rows);
    }
    if (rows.some((row, position) => position && row.parentId !== rows[position - 1].id)) incomplete();
    return Object.freeze({ rows: Object.freeze(rows) });
  };
  const appendCorrelation = (state, record, message) => {
    const row = Object.freeze({
      id: record.data.browserAnchorId,
      parentId: state.rows.at(-1)?.id ?? null,
      kind: record.data.kind,
      requestMessageSha256: record.data.requestMessageSha256,
      requestMessageIdentitySha256: record.data.requestMessageIdentitySha256 ?? null,
      snapshotId: record.data.snapshotId,
      semanticAnchorId: message.id,
      projectionEntryId: record.entryId,
      personaId: record.data.personaId,
    });
    const rows = [...state.rows];
    if (record.data.continuationOf) {
      const priorIndex = rows.findIndex(value => value.projectionEntryId === record.data.continuationOf);
      const prior = rows[priorIndex];
      if (priorIndex < 0 || prior.id !== row.id || prior.kind !== "assistant") incomplete();
      rows[priorIndex] = Object.freeze({ ...row, parentId: prior.parentId });
    } else {
      rows.push(row);
    }
    return Object.freeze({ rows: Object.freeze(rows) });
  };

  // Assemble consecutive completed spans and legacy observations together in
  // semantic order.  A single requested branch can contain several C-R9
  // spans; treating each span as an independent whole answer loses them.
  const byMessage = new Map();
  for (const record of correlations) {
    const id = record.data.piEntryId;
    if (!byMessage.has(id)) byMessage.set(id, []);
    byMessage.get(id).push(record);
  }
  const branchIds = new Set(manager.getBranch(leafId).map(entry => entry.id));
  const cancellations = spans.filter(span => span.cancelled && branchIds.has(span.entryId));
  const appendCancellations = (state, base) => {
    for (;;) {
      const matches = cancellations.filter(span => span.basePiEntryId === base &&
        span.rows[0].parentId === (state.rows.at(-1)?.id ?? null) && !state.rows.some(row => row.id === span.rows[0].id));
      if (!matches.length) return state;
      if (matches.length !== 1) incomplete();
      state = appendSpan(state, matches[0]);
    }
  };
  let states = [Object.freeze({ rows: Object.freeze([]) })];
  for (let index = 0; index < messages.length;) {
    const expectedBase = index === 0 ? null : messages[index - 1].id;
    states = states.map(state => appendCancellations(state, expectedBase));
    const matchingSpans = spans.filter(span => span.own.length > 0 &&
      span.basePiEntryId === expectedBase && sameIdsAt(span.own, index));
    const next = [];
    if (matchingSpans.length) {
      for (const state of states) for (const span of matchingSpans) next.push(appendSpan(state, span));
      index += matchingSpans[0].own.length;
      if (matchingSpans.some(span => span.own.length !== matchingSpans[0].own.length)) incomplete();
    } else {
      const options = byMessage.get(messages[index].id) ?? [];
      if (!options.length) incomplete();
      for (const state of states) for (const record of options) next.push(appendCorrelation(state, record, messages[index]));
      index += 1;
    }
    // No ambiguity to resolve on a single path. Keep the final semantic
    // verification below; avoid serializing every prefix of a long import.
    if (next.length === 1) { states = next; continue; }
    const unique = new Map();
    for (const state of next) {
      // Projection-entry metadata is provenance, not browser semantics.  Two
      // independently persisted observations of the same Pi/browser mapping
      // must collapse here rather than create a false sibling ambiguity.
      const semanticRows = state.rows.map(({ projectionEntryId, ...row }) => row);
      unique.set(canonicalizeRfc8785(semanticRows), state);
    }
    states = [...unique.values()];
    if (!states.length) incomplete();
  }
  states = states.map(state => appendCancellations(state, messages.at(-1)?.id ?? null));
  const canonical = new Map();
  for (const state of states) {
    const semanticRows = state.rows.map(({ projectionEntryId, ...row }) => row);
    canonical.set(canonicalizeRfc8785(semanticRows), state.rows);
  }
  if (canonical.size !== 1) incomplete();
  const rows = [...canonical.values()][0];
  if (throughBrowserAnchorId === undefined) return Object.freeze(rows);
  const index = rows.findIndex(row => row.id === throughBrowserAnchorId);
  if (index < 0 || rows.findLastIndex(row => row.id === throughBrowserAnchorId) !== index) incomplete();
  return Object.freeze(rows.slice(0, index + 1));
}
