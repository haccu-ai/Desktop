const fail = () => { throw new Error("MIRACLE_SNAPSHOT_IDENTITY_INVALID"); };
function currentBranch(readCurrent, signal) {
  signal?.throwIfAborted();
  const current = readCurrent();
  if (!current || typeof current.sessionId !== "string" || !Number.isSafeInteger(current.generation) || !Array.isArray(current.entries)) fail();
  const indexes = new Map();
  for (const [index, entry] of current.entries.entries()) {
    signal?.throwIfAborted();
    if (typeof entry.id !== "string" || indexes.has(entry.id) || (index > 0 && entry.parentId !== current.entries[index - 1].id) || (index === 0 && entry.parentId !== null)) fail();
    indexes.set(entry.id, index);
  }
  const leaf = current.entries.at(-1)?.id ?? null;
  if (current.branchId !== leaf) fail();
  return { current, indexes };
}
function stillCurrent(readCurrent, before, signal) {
  signal?.throwIfAborted();
  const now = readCurrent();
  if (!now || now.sessionId !== before.sessionId || now.generation !== before.generation || now.branchId !== before.branchId) fail();
}
function scan(entries, indexes, validateSnapshotData, signal) {
  let compaction = null, predecessor = null, selected = null;
  for (const [index, entry] of entries.entries()) {
    signal?.throwIfAborted();
    if (entry.type === "compaction") {
      predecessor = selected;
      selected = null;
      compaction = entry.fromHook === false ? { entry, index } : null;
      // Extension replacement interrupts native lineage; never revive an older state.
      if (!compaction) predecessor = null;
      continue;
    }
    if (!compaction || entry.type !== "custom" || entry.customType !== "mira.context.v1") continue;
    const data = entry.data;
    if (!data || data.schemaVersion !== 1 || !Number.isSafeInteger(data.stateVersion) || data.stateVersion < 1) continue;
    if (data.sourceCompactionEntryId !== compaction.entry.id || data.sourceFirstKeptEntryId !== compaction.entry.firstKeptEntryId) continue;
    const kept = indexes.get(data.sourceFirstKeptEntryId);
    if (kept === undefined || kept >= compaction.index) continue;
    if (data.sourcePreviousSnapshotEntryId !== (predecessor?.entryId ?? null) || data.stateVersion !== (predecessor?.data.stateVersion ?? 0) + 1) continue;
    let valid = false;
    try { valid = validateSnapshotData(data) === true; } catch { signal?.throwIfAborted(); }
    if (!valid) continue;
    const evidence = Object.entries(data.canonicalState).flatMap(([name, value]) => name === "objective" ? (value ? [value] : []) : value).flatMap((item) => item.evidenceEntryIds ?? []);
    const eligible = evidence.every((id) => {
      const sourceIndex = indexes.get(id), source = entries[sourceIndex];
      if (sourceIndex === undefined || sourceIndex >= compaction.index || source.type !== "message" || !["user", "assistant"].includes(source.message?.role)) return false;
      const content = source.message.content;
      return (source.message.role === "user" && typeof content === "string") || (Array.isArray(content) && content.length > 0 && content.every((part) => part?.type === "text" && typeof part.text === "string"));
    });
    if (!eligible) continue;
    selected = { entryId: entry.id, data: structuredClone(data), compactionEntryId: compaction.entry.id };
  }
  return selected;
}
function freeze(value) {
  if (value && typeof value === "object") { for (const child of Object.values(value)) freeze(child); Object.freeze(value); }
  return value;
}

// Content/envelope validator is supplied by the existing schema owner, never model data.
export function resolveSnapshot({ readCurrent, validateSnapshotData, signal }) {
  if (typeof validateSnapshotData !== "function") throw new TypeError("MIRACLE_SNAPSHOT_VALIDATOR_REQUIRED");
  const { current, indexes } = currentBranch(readCurrent, signal);
  const selected = scan(current.entries, indexes, validateSnapshotData, signal);
  stillCurrent(readCurrent, current, signal);
  return selected ? freeze(selected) : null;
}

export function capturePredecessor({ readCurrent, validateSnapshotData, signal }) {
  const { current } = currentBranch(readCurrent, signal);
  const predecessor = resolveSnapshot({ readCurrent, validateSnapshotData, signal });
  stillCurrent(readCurrent, current, signal);
  return freeze({ sessionId: current.sessionId, generation: current.generation, branchId: current.branchId, beforeIds: current.entries.map((entry) => entry.id), predecessor });
}

export function resolveNewNativeCompaction({ capture, readCurrent, expectedFirstKeptEntryId, fromExtension, signal }) {
  const { current, indexes } = currentBranch(readCurrent, signal);
  if (!capture || fromExtension !== false || capture.sessionId !== current.sessionId || capture.generation !== current.generation) return null;
  if (capture.beforeIds.length > current.entries.length || capture.beforeIds.some((id, index) => current.entries[index].id !== id)) return null;
  const additions = current.entries.slice(capture.beforeIds.length).filter((entry) => entry.type === "compaction");
  if (additions.length !== 1) return null;
  const compaction = additions[0], keptIndex = indexes.get(expectedFirstKeptEntryId);
  if (compaction.fromHook !== false || compaction.firstKeptEntryId !== expectedFirstKeptEntryId || keptIndex === undefined || keptIndex >= capture.beforeIds.length) return null;
  if (capture.predecessor && !capture.beforeIds.includes(capture.predecessor.entryId)) return null;
  stillCurrent(readCurrent, current, signal);
  return freeze({ compaction: structuredClone(compaction), predecessor: capture.predecessor, sessionId: current.sessionId, generation: current.generation, branchId: current.branchId });
}
