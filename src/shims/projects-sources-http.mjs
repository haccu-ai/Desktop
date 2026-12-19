import { ATTACHMENT_FORMATS } from "../lib/attachment-formats.mjs";

const sourcePath = row => `mira-source:${row.id}:${row.revision}`;
// The selected public source row: the browser never sees internal
// revision/hash/provenance data, only the indexing truth the frozen source
// UI polls (state, error, chunk count).
const sourceDto = (row, status) => Object.freeze({
  name: row.name, createdAt: row.createdAt, path: sourcePath(row), bytes: row.bytes,
  indexing: Object.freeze({ state: status.state, error: status.error, chunks: status.chunks }),
});

// The parent bridge owns route matching, origin validation and cancellation.
export async function scopedSources({ projects, ownerKind, ownerId, name, req, url, signal, readBinary, readJson, invalid }) {
  const owned = row => row.ownerKind === ownerKind && row.ownerId === ownerId;
  if (req.method === "GET") {
    if (url.searchParams.has("view") && url.searchParams.size === 1) {
      return projects.exports.previewSource({ ownerKind, ownerId, path:url.searchParams.get("view"), visual:true },signal);
    }
    if (url.searchParams.has("preview") && url.searchParams.size === 1) {
      return projects.exports.previewSource({ ownerKind, ownerId, path:url.searchParams.get("preview") },signal);
    }
    if (url.search) throw invalid();
    const state = projects.catalog.snapshot();
    if (!state[ownerKind].some(row => row.id === ownerId)) throw invalid("MIRA_PROJECTS_NOT_FOUND");
    const rows = state.sources.filter(owned);
    const statuses = projects.index.indexStatuses(rows.map(({ id, revision, contentHash }) => ({ id, revision, contentHash })));
    return { sources: rows.map((row, index) => sourceDto(row, statuses[index])) };
  }
  const params = [...url.searchParams.entries()];
  if (req.method === "POST" && params.length === 1 && params[0][0] === "bulk") {
    const mode = params[0][1];
    if (!["preview", "delete", "remove"].includes(mode)) throw invalid();
    const {paths, revision} = await readJson(req, signal, ["paths","revision"]);
    if (!Array.isArray(paths) || !paths.length || paths.length > 200 || paths.some((path) => typeof path !== "string" || path.length > 200 || !path.startsWith("mira-source:")) ||
        (revision !== undefined && !Number.isSafeInteger(revision)) || (mode === "delete" && revision === undefined)) throw invalid();
    try {
      if (mode === "preview") return projects.catalog.previewSources(ownerKind, ownerId, paths);
      const removed = await projects.sources.removeSelected({ ownerKind, ownerId, paths, revision, scoped: mode === "remove" }, signal);
      return { ok: true, removed };
    } catch (error) {
      if (error?.code === "MIRA_CATALOG_STALE") throw invalid("MIRA_PROJECTS_STALE");
      if (error?.code === "MIRA_CATALOG_INVALID") throw invalid();
      throw error;
    }
  }
  if (req.method === "POST") {
    if (params.length !== 1 || params[0][0] !== "name") throw invalid();
    const filename = params[0][1];
    if (filename.length > 180 || filename.includes("/") || filename === "." || filename === "..") throw invalid();
    const format = ATTACHMENT_FORMATS.get(filename.slice(filename.lastIndexOf(".")).toLowerCase());
    if (!format) throw invalid("MIRA_PROJECTS_FORMAT");
    const absent = req.headers["if-none-match"];
    const ownerCreatedAt = req.headers["x-mira-project-created"];
    if (absent !== undefined && absent !== "*") throw invalid();
    if (ownerCreatedAt !== undefined && (ownerKind !== "projects" || absent !== "*")) throw invalid();
    const body = await readBinary(req, signal);
    const spec = { ownerKind, ownerId, ownerCreatedAt, name: filename, body, format, origin: { kind: "upload" } };
    const record = absent === "*"
      ? await projects.sources.publishNew(spec, signal)
      : await projects.sources.publishUpload(spec, signal);
    return { source: sourceDto(record, { state: "queued", error: null, chunks: 0 }) };
  }
  if (req.method === "DELETE" && name !== undefined) {
    if (name.length > 180 || params.length !== 1 || params[0][0] !== "path") throw invalid();
    const row = projects.catalog.snapshot().sources.find(item => owned(item) && item.name === name);
    if (!row) throw invalid("MIRA_PROJECTS_NOT_FOUND");
    if (params[0][1] !== sourcePath(row)) throw invalid("MIRA_PROJECTS_STALE");
    const { id, revision, contentHash } = row;
    await projects.sources.remove({ ownerKind, ownerId, name, expected: { id, revision, contentHash } }, signal);
    return { ok: true };
  }
  throw invalid("MIRA_PROJECTS_METHOD", "GET, POST, DELETE");
}
