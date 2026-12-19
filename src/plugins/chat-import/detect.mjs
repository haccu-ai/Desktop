// Recognition by content. Each adapter's recognise(entries) is asked in
// Appendix B's order and returns the entries it claims; each entry goes to
// exactly one adapter, later adapters see only what earlier ones did not
// claim, and anything left is not a chat (reason.notChat). Names and paths
// are never evidence; the adapter decides from what the entries hold.

export class DetectError extends Error {
  constructor(adapter, problem) { super(`chat-import detection, adapter ${adapter}: ${problem}`); this.code = "MIRA_CHAT_IMPORT_DETECT"; }
}

export async function detect(entries, registry) {
  let rest = [...entries];
  const groups = [];
  for (const adapter of registry.adapters) {
    if (!rest.length) break;
    const claimed = await adapter.recognise(rest);
    if (!Array.isArray(claimed)) throw new DetectError(adapter.manifest.id, "recognise must return the entries it claims");
    const given = new Set(rest);
    const taken = new Set();
    for (const entry of claimed) {
      if (!given.has(entry)) throw new DetectError(adapter.manifest.id, "claimed an entry it was not given");
      taken.add(entry);
    }
    if (!taken.size) continue;
    groups.push({ adapter, entries: rest.filter((entry) => taken.has(entry)) });
    rest = rest.filter((entry) => !taken.has(entry));
  }
  const unrecognised = [];
  for (const entry of rest) {
    let reason = "reason.notChat";
    // O4: Takeout activity is recognisable, but is not a chat source.
    if (entry.kind === "json-element" && /^MyActivity\.json$/i.test(entry.path?.split("/").at(-1) ?? "")) {
      const row = await entry.json().catch(() => null);
      if (typeof row?.header === "string" &&
        typeof row.title === "string" && typeof row.time === "string" && Array.isArray(row.products)) reason = "reason.unsupported";
    }
    unrecognised.push({entry,reason});
  }
  return { groups, unrecognised };
}
