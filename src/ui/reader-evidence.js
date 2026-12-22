import { openReaderThread, openReaderSource } from "./reader-pane.js";
import { viewSource } from "./reader-documents.js";
import { normaliseTerms } from "./reader-matches.js";

// Open the shared reader on a Tags parent card (thread or source) with its
// matching review items. The reader resolves matches against the authorised
// passages it actually loads; nothing here copies or edits evidence.
export function peekEvidence(parent, matches, terms, options = {}) {
  const item = parent?.parentItem || parent;
  if (!item) return;
  const evidence = {matches:[...(matches || [])], terms:normaliseTerms(terms), shareItems:options.shareItems};
  if (item.kind === "source") {
    const load = options.load || (item.source && item.url ? signal => viewSource(item.url,item.source,signal) : null);
    if (!load) return;
    return openReaderSource(item.source,{...options,load,evidence});
  }
  if (!item.record) return;
  return openReaderThread(item.record,{projectId:item.projectId ?? null,...options,evidence});
}
