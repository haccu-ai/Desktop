// Claude's physical parent links may cross attachments or other invisible
// rows. Bind the summary to a descendant, never to a shared fork point.
export function attachClaudeSummaries(messages, links, sessionId) {
  const visible = new Map(messages.map(m => [m.sourceId,m]));
  const children = Map.groupBy(links.keys(),id => links.get(id).parent);
  const leaves = new Set(visible.keys());
  for (const message of messages) leaves.delete(message.parentSourceId);
  for (const [id, link] of links) {
    if (!link.summary || link.sessionId !== sessionId) continue;
    const same = row => row?.sessionId === sessionId && row.agent === link.agent && row.sidechain === link.sidechain;
    const seen = new Set([id]);
    let up = link.parent, boundary = false, shared = false;
    while (!visible.has(up) && same(links.get(up)) && !seen.has(up)) {
      seen.add(up);
      shared ||= children.get(up)?.length > 1;
      const row = links.get(up);
      if (row.summary && !boundary) break;
      boundary ||= row.boundary;
      up = row.parent;
    }
    if (!boundary || (up != null && (!visible.has(up) || !same(links.get(up))))) continue;
    const queue = [id];
    let terminal = true;
    for (const key of queue) for (const child of children.get(key) ?? []) {
      const row = links.get(child);
      if (!same(row) || seen.has(child)) continue;
      seen.add(child);
      if (row.boundary || row.summary) terminal = false;
      else if (visible.has(child)) {
        const message = visible.get(child);
        if (message.parentSourceId === (up ?? null)) message.miraHandover = link.summary;
        terminal = false;
      } else queue.push(child);
    }
    if (terminal && !shared && leaves.has(up) && children.get(up)?.length === 1)
      visible.get(up).miraHandover = link.summary;
  }
}
