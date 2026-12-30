import { validShareDestinations } from "../lib/share-destinations.mjs";
import { scopedSources } from "./projects-sources-http.mjs";
import { ATTACHMENT_FORMATS } from "../lib/attachment-formats.mjs";
// Projects domain HTTP adapter (DP08/DP12).  Decodes the frozen same-origin
// route/body shapes once and delegates to the projects-rag handle; domain
// authorization, revisions and storage stay in the plugin.  Returns true once
// the adapter answered, false when the path is not its route.
const JSON_LIMIT = 32 * 1024 * 1024;
const BINARY_LIMIT = 64 * 1024 * 1024;
const UUID = /^[0-9a-f-]{36}$/;
const COLLECTIONS = Object.freeze(["projects", "portfolios", "libraries", "personas"]);
const SOURCE_KINDS = Object.freeze(["projects", "portfolios", "libraries"]);
// Persona files support scoped sources and selected archives only.
const FILE_OWNER_KINDS = Object.freeze([...SOURCE_KINDS, "personas"]);
const errors = Object.freeze({
  MIRA_SETUP_INVALID: [400, "Choose a HACCU Desktop setup file exported from this section."],
  MIRA_SETUP_CONFLICT: [409, "A different item already uses this identifier. Your existing item has been kept."],
  MIRA_PERSONA_FILE_INVALID: [400, "Choose a HACCU Desktop personas JSON file with a valid name, description, colour and model choice for each persona."],
  MIRA_PERSONA_TITLE_INVALID: [400, "Enter a persona name of up to 80 characters."],
  MIRA_PERSONA_DESCRIPTION_INVALID: [400, "Enter a persona description of up to 20,000 characters."],
  MIRA_PROJECTS_ORIGIN: [403, "The request origin is not permitted"],
  MIRA_PROJECTS_METHOD: [405, "This project operation is unavailable."],
  MIRA_PROJECTS_INPUT_INVALID: [400, "The project request is invalid."],
  MIRA_PROJECTS_NOT_FOUND: [404, "The project record is unavailable."],
  MIRA_PROJECTS_STALE: [409, "The project record changed. Refresh and try again."],
  MIRA_PROJECTS_CONFLICT: [409, "A project operation is already in progress."],
  MIRA_PROJECTS_TOO_LARGE: [413, "The project request is too large."],
  MIRA_PROJECTS_FORMAT: [415, "This source format is unsupported."],
  MIRA_PROJECTS_UNAVAILABLE: [503, "Project data is unavailable."],
  MIRA_PROJECTS_FAILED: [500, "The project operation failed."],
  MIRA_EXPORT_PROTECTED_DESTINATION: [403, "The project operation failed."],
});
const ownerStatus = Object.freeze({
  MIRA_EXPORT_PROTECTED_DESTINATION: errors.MIRA_EXPORT_PROTECTED_DESTINATION[0],
  MIRA_CATALOG_INVALID: 400, MIRA_SOURCE_INVALID: 400, MIRA_SOURCE_CONTENT_INVALID: 400, MIRA_EXPORT_INVALID: 400, MIRA_ARCHIVE_INVALID: 400,
  MIRA_EXPORT_INPUT_INVALID: 400, MIRA_EXPORT_MESSAGES_INVALID: 400, MIRA_EXPORT_THREADS_INVALID: 400, MIRA_EXPORT_TOKEN_INVALID: 400,
  MIRA_EXPORT_ACTION_INVALID: 400, MIRA_EXPORT_SUBJECT_INVALID: 400, MIRA_EXPORT_SELECTION_EMPTY: 400, MIRA_DOCUMENT_TOOL_INVALID: 400,
  MIRA_CATALOG_NOT_FOUND: 404, MIRA_SOURCE_NOT_FOUND: 404, MIRA_EXPORT_NOT_FOUND: 404, MIRA_ARTIFACT_NOT_FOUND: 404,
  MIRA_IMPORT_CHANGED_SINCE: 409, MIRA_CATALOG_STALE: 409, MIRA_PROJECT_SCOPE_STALE: 409, MIRA_SOURCE_STALE: 409, MIRA_EXPORT_TARGET_STALE: 409, MIRA_EXPORT_PORTFOLIO_STALE: 409,
  MIRA_EXPORT_NAME_CONFLICT: 409, MIRA_EXPORT_MEMBERSHIP_STALE: 409, MIRA_ARCHIVE_MEMBERSHIP_STALE: 409, MIRA_ARCHIVE_SOURCE_STALE: 409,
  MIRA_EXPORT_ACTION_STALE: 409, MIRA_EXPORT_TOKEN_STALE: 409, MIRA_ARTIFACT_COMMIT_UNCERTAIN: 409,
  MIRA_SOURCE_TOO_LARGE: 413, MIRA_EXPORT_INPUT_TOO_LARGE: 413, MIRA_EXPORT_MESSAGES_TOO_LARGE: 413, MIRA_EXPORT_THREADS_TOO_LARGE: 413, MIRA_ARCHIVE_ENTRIES_EXCEEDED: 413,
  MIRA_SOURCE_RETIRED: 503, MIRA_CATALOG_RETIRED: 503, MIRA_EXPORTS_RETIRED: 503, MIRA_ARTIFACT_RETIRED: 503, MIRA_ARTIFACT_UNINITIALIZED: 503,
  MIRA_CATALOG_UNINITIALIZED: 503, MIRA_SOURCE_UNINITIALIZED: 503, MIRA_DOCUMENT_SERVICE_RETIRED: 503,
});
const STATUS_CODE = Object.freeze({ 400: "MIRA_PROJECTS_INPUT_INVALID", 404: "MIRA_PROJECTS_NOT_FOUND", 409: "MIRA_PROJECTS_STALE", 413: "MIRA_PROJECTS_TOO_LARGE", 415: "MIRA_PROJECTS_FORMAT", 503: "MIRA_PROJECTS_UNAVAILABLE", 500: "MIRA_PROJECTS_FAILED" });
const ROUTE_STATUS = Object.freeze({ MIRA_SETUP_INVALID:400, MIRA_SETUP_CONFLICT:409, MIRA_PERSONA_FILE_INVALID: 400, MIRA_PERSONA_TITLE_INVALID: 400, MIRA_PERSONA_DESCRIPTION_INVALID: 400, MIRA_PROJECTS_INPUT_INVALID: 400, MIRA_PROJECTS_NOT_FOUND: 404, MIRA_PROJECTS_STALE: 409, MIRA_PROJECTS_TOO_LARGE: 413, MIRA_PROJECTS_FORMAT: 415, MIRA_PROJECTS_UNAVAILABLE: 503, MIRA_PROJECTS_FAILED: 500 });
const statusMessage = (status, code) => (status === 409 && (code === "MIRA_EXPORT_NAME_CONFLICT" || code === "MIRA_ARTIFACT_COMMIT_UNCERTAIN") ? errors.MIRA_PROJECTS_CONFLICT[1] : errors[STATUS_CODE[status]][1]);
const invalid = (code = "MIRA_PROJECTS_INPUT_INVALID", allow = null) => Object.assign(new Error(code), { code, allow });
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const stringField = (value, key, max, required = true) => {
  if (value[key] === undefined) { if (required) throw invalid(); return undefined; }
  if (typeof value[key] !== "string" || value[key].length > max) throw invalid();
  return value[key];
};
const personaField = (body, key) => {
  const max = key === "title" ? 80 : 20000;
  if (typeof body[key] !== "string" || !body[key].trim() || body[key].length > max)
    throw invalid(key === "title" ? "MIRA_PERSONA_TITLE_INVALID" : "MIRA_PERSONA_DESCRIPTION_INVALID");
  return body[key];
};
const listField = (value, key, required = true) => {
  if (value[key] === undefined) { if (required) throw invalid(); return undefined; }
  if (!Array.isArray(value[key]) || value[key].some((item) => typeof item !== "string" || !item)) throw invalid();
  return value[key];
};
// The frozen wire requires ID arrays to carry unique IDs: a duplicate is an
// invalid request, never silently normalized into a different mutation.
const uniqueList = (value) => {
  if (new Set(value).size !== value.length) throw invalid();
  return value;
};
const boolField = (value, key) => {
  if (value[key] === undefined) return undefined;
  if (typeof value[key] !== "boolean") throw invalid();
  return value[key];
};
const chatId = (value) => {
  if (typeof value !== "string" || !value || Buffer.byteLength(value, "utf8") > 512) throw invalid();
  return value;
};
const ID = /^[a-z0-9-]{1,80}$/;
const safeId = (value) => {
  if (!ID.test(value)) throw invalid("MIRA_PROJECTS_NOT_FOUND");
  return value;
};

export function createProjectsHttp({ projects, files, port, readLocalTargets = () => [] } = {}) {
  if (!plain(projects) || typeof projects.catalog?.snapshot !== "function" || !plain(files) || typeof files.open !== "function" || typeof files.email !== "function") throw invalid("MIRA_PROJECTS_UNAVAILABLE");
  // R05-E: the actual bound port is decoder authority for the same-origin
  // guard; the request's own Host header is never the reference.
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw invalid("MIRA_PROJECTS_UNAVAILABLE");
  const actualHost = `127.0.0.1:${port}`;
  const actualOrigin = `http://127.0.0.1:${port}`;
  const unavailable = () => Object.assign(new Error("MIRA_PROJECTS_UNAVAILABLE"), { code: "MIRA_PROJECTS_UNAVAILABLE" });
  const requireOwner = (owner) => { if (typeof owner !== "function") throw unavailable(); };
  const json = (res, status, body) => {
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    res.end(JSON.stringify(body));
  };
  const segments = (pathname) => {
    const parts = pathname.split("/");
    if (parts[0] !== "" || parts[1] !== "_runtime") throw invalid("MIRA_PROJECTS_NOT_FOUND");
    return parts.slice(2).map((part) => {
      if (part.includes("\0")) throw invalid();
      let decoded;
      try { decoded = decodeURIComponent(part); } catch { throw invalid(); }
      if (!decoded || decoded === "." || decoded === ".." || decoded.includes("\0")) throw invalid();
      return decoded;
    });
  };
  const readJson = async (req, signal, allowed) => {
    let bytes = 0;
    const chunks = [];
    for await (const chunk of req) {
      signal.throwIfAborted();
      bytes += chunk.byteLength;
      if (bytes > JSON_LIMIT) throw invalid("MIRA_PROJECTS_TOO_LARGE");
      chunks.push(chunk);
    }
    if (!chunks.length) throw invalid();
    let parsed;
    try { parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw invalid(); }
    if (!plain(parsed) || Object.keys(parsed).some((key) => !allowed.includes(key))) throw invalid();
    return parsed;
  };
  const readBinary = async (req, signal) => {
    let bytes = 0;
    const chunks = [];
    for await (const chunk of req) {
      signal.throwIfAborted();
      bytes += chunk.byteLength;
      if (bytes > BINARY_LIMIT) throw invalid("MIRA_PROJECTS_TOO_LARGE");
      chunks.push(chunk);
    }
    if (!bytes) throw invalid();
    return Buffer.concat(chunks);
  };
  const keyFor = (kind) => (kind === "libraries" ? "library" : kind === "portfolios" ? "portfolio" : kind === "personas" ? "persona" : "project");
  const collectionRow = (state, kind, id) => {
    const rows = kind === "projects" ? state.projects : kind === "portfolios" ? state.portfolios : kind === "libraries" ? state.libraries : state.personas;
    return rows.find((row) => row.id === id);
  };
  const handle = async (req, res, options = {}) => {
    let url;
    try { url = new URL(req.url ?? "", "http://localhost"); } catch { return false; }
    if (url.protocol !== "http:" || url.hash) return false;
    // R06-A: the exact owned path/route-table match is determined
    // synchronously after the URL parse and before any AbortController, body
    // read or listener attachment; an unowned path returns false with zero
    // listener operations and zero owner calls.
    let parts;
    try { parts = segments(url.pathname); } catch { return false; }
    const [head, second, third, fourth] = parts;
    const owned =
      ((parts.length === 1 || parts.length === 2) && COLLECTIONS.includes(head) || parts.length === 1 && head === "knowledge") ||
      (parts.length === 3 && head === "chats" && (third === "projects" || third === "personas")) ||
      (FILE_OWNER_KINDS.includes(head) && parts[2] === "sources" && (parts.length === 3 || (parts.length === 4 && req.method === "DELETE"))) ||
      (parts.length === 2 && head === "attachments" && second === "extract") ||
      (parts.length === 3 && head === "projects" && third === "exports") ||
      (parts.length === 3 && ((FILE_OWNER_KINDS.includes(head) && third === "archive-exports") || (SOURCE_KINDS.includes(head) && third === "setup"))) ||
      (parts.length === 2 && head === "files" && ["open", "email", "location"].includes(second)) ||
      (parts.length === 3 && head === "artifacts" && third === "download");
    if (!owned) return false;
    let matched = false;
    const controller = new AbortController();
    const abort = () => controller.abort();
    req.on("aborted", abort);
    res.on("close", abort);
    req.socket?.on("close", abort);
    try {
      // R05-E: the recognized route claims ownership under the actual
      // same-origin guard (Host exact, Origin absent or equal); a hostile
      // Host/Origin fails before any body/path owner work, on GET/HEAD too.
      const claim = (request) => {
        matched = true;
        if (request.headers.host !== actualHost || (request.headers.origin !== undefined && request.headers.origin !== actualOrigin)) throw invalid("MIRA_PROJECTS_ORIGIN");
      };
      const signal = controller.signal;
      if (SOURCE_KINDS.includes(head) && third === "setup") {
        claim(req);
        if (url.search || req.method !== "GET") throw invalid();
        return json(res, 200, projects.catalog.exportSetup(head, safeId(second))), true;
      }
      // Collection reads, creation, and single-record mutations.
      if ((parts.length === 1 || parts.length === 2) && COLLECTIONS.includes(head) || parts.length === 1 && head === "knowledge") {
        claim(req);
        const rollback = head === "projects" && parts.length === 2 && req.method === "DELETE" && url.search === "?rollback";
        if (url.search && !rollback) throw invalid();
        if (SOURCE_KINDS.includes(head) && second === "import" && req.method === "POST") {
          const {file, availableThreads} = await readJson(req, signal, ["file","availableThreads"]);
          return json(res, 200, await projects.catalog.importSetup(head, file, availableThreads)), true;
        }
        if (head === "personas" && second === "import" && req.method === "POST") {
          const bundle = await readJson(req, signal, ["format", "version", "personas"]);
          return json(res, 200, await projects.catalog.importPersonas(bundle, bundle.version === 2 ? readLocalTargets() : [])), true;
        }
        if (parts.length === 1) {
          if (req.method !== "GET" && req.method !== "POST") throw invalid("MIRA_PROJECTS_METHOD", "GET, POST");
          if (req.method === "GET") {
            const state = projects.catalog.snapshot();
            if (head === "knowledge") return json(res, 200, { portfolios: state.portfolios, libraries: state.libraries }), true;
            if (head === "projects") return json(res, 200, { projects: state.projects, chats: state.chats }), true;
            // The retained assignment structure is the wire: each conversation
            // record keeps its {selections:{projectId:{personaIds}}} shape so
            // the frozen UI can reload the complete per-project selections.
            if (head === "personas") return json(res, 200, { personas: state.personas, chats: state.personaChats }), true;
            if (head === "portfolios") return json(res, 200, { portfolios: state.portfolios }), true;
            return json(res, 200, { libraries: state.libraries }), true;
          }
          const body = await readJson(req, signal, head === "personas" ? ["title", "instructions", "discussionPrompt", "modelBinding", "colour"] : head === "projects" ? ["name", "summary", "portfolioIds", "libraryIds", "threadIds"] : ["name", "description", "projectIds"]);
          requireOwner(projects.catalog.createRecord);
          // DP14: the project plus its selected portfolio/library/thread
          // memberships commit in one catalog mutation; the response carries
          // the committed membership facts (threadIds array) so the frozen UI
          // never replays the attachments against the already-committed state.
          const memberships = head === "projects"
            ? { portfolioIds: uniqueList(listField(body, "portfolioIds", false) ?? []).map(safeId),
                libraryIds: uniqueList(listField(body, "libraryIds", false) ?? []).map(safeId),
                threadIds: uniqueList(listField(body, "threadIds", false) ?? []).map(chatId) }
            : {};
          const { id, state } = await projects.catalog.createRecord(head, head === "personas"
            ? { title: personaField(body, "title"), instructions: personaField(body, "instructions"), ...(Object.hasOwn(body,"discussionPrompt") ? {discussionPrompt:body.discussionPrompt} : {}), ...(Object.hasOwn(body,"colour") ? {colour:body.colour} : {}), ...(Object.hasOwn(body, "modelBinding") ? { modelBinding: body.modelBinding } : {}) }
            : head === "projects"
              ? { name: stringField(body, "name", 80), summary: stringField(body, "summary", 1000, false) ?? "", ...memberships }
              : { name: stringField(body, "name", 80), description: stringField(body, "description", 1000, false) ?? "", projectIds: uniqueList(listField(body, "projectIds", false) ?? []) });
          const created = collectionRow(state, head, id);
          if (!created) throw invalid("MIRA_PROJECTS_FAILED");
          if (head === "projects") {
            return json(res, 200, { project: created, portfolios: state.portfolios, libraries: state.libraries, threadIds: memberships.threadIds }), true;
          }
          return json(res, 200, { [keyFor(head)]: created }), true;
        }
        if (req.method !== "GET" && req.method !== "PUT" && req.method !== "DELETE") throw invalid("MIRA_PROJECTS_METHOD", "GET, PUT, DELETE");
        const id = safeId(second);
        if (req.method === "PUT") {
          const body = await readJson(req, signal, ["name", "summary", "description", "projectIds", "title", "instructions", "discussionPrompt", "modelBinding", "colour"]);
          const allowedFields = head === "projects" ? ["name", "summary"] : head === "personas" ? ["title", "instructions", "discussionPrompt", "modelBinding", "colour"] : ["name", "description", "projectIds"];
          const input = {};
          for (const key of Object.keys(body)) {
            if (!allowedFields.includes(key)) throw invalid();
            const value = ["modelBinding","colour","discussionPrompt"].includes(key) ? body[key] : head === "personas" ? personaField(body, key) : key === "projectIds" ? listField(body, key, false) : key === "instructions" ? stringField(body, key, 20000, false) : stringField(body, key, key === "name" || key === "title" ? 80 : 1000, false);
            if (value !== undefined) input[key] = value;
          }
          if (!Object.keys(input).length) throw invalid();
          await projects.catalog.update(head, id, input);
          const row = collectionRow(projects.catalog.snapshot(), head, id);
          if (!row) throw invalid("MIRA_PROJECTS_NOT_FOUND");
          return json(res, 200, { [keyFor(head)]: row }), true;
        }
        if (req.method === "DELETE") {
          // Owner deletion commits the tombstone and then reclaims the
          // owner's physical source blobs through the source-store, so the
          // delete path cannot strand hash-addressed content.
          let expected;
          if (rollback) {
            const keys = ["portfolioIds", "libraryIds", "threadIds", "paths"];
            expected = await readJson(req, signal, ["project", ...keys]);
            if (!plain(expected.project) || expected.project.id !== id) throw invalid();
            for (const key of keys) uniqueList(listField(expected, key));
          }
          await projects.sources.removeOwner(head, id, signal, expected);
          return json(res, 200, { ok: true }), true;
        }
        const row = collectionRow(projects.catalog.snapshot(), head, id);
        if (!row) throw invalid("MIRA_PROJECTS_NOT_FOUND");
        return json(res, 200, { [keyFor(head)]: row }), true;
      }
      // Chat metadata assignments.
      if (parts.length === 3 && head === "chats" && (third === "projects" || third === "personas")) {
        claim(req);
        if (req.method !== "PUT") throw invalid("MIRA_PROJECTS_METHOD", "PUT");
        if (url.search) throw invalid();
        const conversationId = chatId(second);
        if (third === "projects") {
          const body = await readJson(req, signal, ["projectIds"]);
          const projectIds = uniqueList(listField(body, "projectIds", false) ?? []).map(safeId);
          await projects.catalog.setChatProjects(conversationId, projectIds);
          return json(res, 200, { projectIds }), true;
        }
        const body = await readJson(req, signal, ["projectId", "personaIds"]);
        const projectId = safeId(stringField(body, "projectId", 80));
        const personaIds = uniqueList(listField(body, "personaIds", false) ?? []).map(safeId);
        await projects.catalog.setChatPersonas(conversationId, projectId, personaIds);
        // The complete retained assignment — including selections for other
        // projects — is the reload wire shape the frozen UI stores.
        return json(res, 200, { assignment: projects.catalog.snapshot().personaChats[conversationId] }), true;
      }
      // Scoped sources: list, upload, delete.
      if (FILE_OWNER_KINDS.includes(head) && parts[2] === "sources" && (parts.length === 3 || (parts.length === 4 && req.method === "DELETE"))) {
        claim(req);
        const result = await scopedSources({ projects, ownerKind: head, ownerId: safeId(second), name: fourth,
          req, url, signal, readBinary, readJson, invalid });
        // Never serve uploaded bytes as active same-origin content. Only the
        // reader creates an in-memory URL for a supported viewer format.
        if (Buffer.isBuffer(result.media)) {
          if (!res.destroyed && !res.writableEnded) {
            res.writeHead(200, { "content-type":"application/octet-stream", "content-disposition":"attachment",
              "cache-control":"no-store", "x-content-type-options":"nosniff", "cross-origin-resource-policy":"same-origin",
              "x-mira-reader-type":result.format });
            res.end(result.media);
          }
          return true;
        }
        json(res, 200, result);
        return true;
      }
      // Attachment text extraction for the composer.
      if (parts.length === 2 && head === "attachments" && second === "extract") {
        claim(req);
        if (req.method !== "POST") throw invalid("MIRA_PROJECTS_METHOD", "POST");
        const params = [...url.searchParams.entries()];
        if (params.length !== 1 || params[0][0] !== "name") throw invalid();
        const extension = String(params[0][1]).slice(String(params[0][1]).lastIndexOf(".")).toLowerCase();
        if (!ATTACHMENT_FORMATS.get(extension)) throw invalid("MIRA_PROJECTS_FORMAT");
        const body = await readBinary(req, signal);
        requireOwner(projects.exports.extractAttachment);
        const result = await projects.exports.extractAttachment({ name: params[0][1], body }, signal);
        return json(res, 200, result), true;
      }
      // Conversation export selection.
      if (parts.length === 3 && head === "projects" && third === "exports") {
        claim(req);
        if (url.search) throw invalid();
        if (req.method === "GET") return json(res,200,{targets:await projects.exports.shareTargets(signal)}), true;
        if (req.method !== "POST") throw invalid("MIRA_PROJECTS_METHOD", "GET, POST");
        const body = await readJson(req, signal, ["title", "format", "messages", "generatedReport", "addToProject", "sourceProjectId", "portfolioId", "memoryType", "saveAs", "email", "destination", "destinations"]);
        const messages = body.messages;
        if (!Array.isArray(messages) || !messages.length || messages.some((row) => !plain(row) || Object.keys(row).length !== 2 || !Object.hasOwn(row, "role") || !Object.hasOwn(row, "content") || !["user", "assistant"].includes(row.role) || typeof row.content !== "string" || !row.content)) throw invalid();
        const addToProject = boolField(body, "addToProject");
        const selection = {
          title: stringField(body, "title", 1000), format: body.format, messages, addToProject, sourceProjectId: body.sourceProjectId ?? null,
          portfolioId: body.portfolioId ?? null, memoryType: body.memoryType ?? "note", saveAs: boolField(body, "saveAs"), email: boolField(body, "email"), projectId: safeId(second),
        };
        if (!["pdf", "md", "txt", "docx"].includes(selection.format) || typeof selection.addToProject !== "boolean" || typeof selection.saveAs !== "boolean" || typeof selection.email !== "boolean") throw invalid();
        if (boolField(body, "generatedReport")) selection.generatedReport = true;
        if (!validShareDestinations(body)) throw invalid();
        if (body.destination !== undefined) selection.destination = body.destination;
        if (body.destinations !== undefined) selection.destinations = body.destinations;
        if (selection.addToProject) {
          if (typeof selection.sourceProjectId !== "string" || !ID.test(selection.sourceProjectId)) throw invalid();
          if (typeof selection.memoryType !== "string" || !["note", "decision", "assumption", "instruction"].includes(selection.memoryType)) throw invalid();
        }
        if (selection.portfolioId !== null && (typeof selection.portfolioId !== "string" || !ID.test(selection.portfolioId))) throw invalid();
        if (selection.sourceProjectId !== null && (typeof selection.sourceProjectId !== "string" || !ID.test(selection.sourceProjectId))) throw invalid();
        requireOwner(projects.exports.conversation);
        return json(res, 200, await projects.exports.conversation(selection, signal)), true;
      }
      // Archive export selection for the three owner kinds.
      if (parts.length === 3 && FILE_OWNER_KINDS.includes(head) && third === "archive-exports") {
        claim(req);
        if (req.method !== "POST") throw invalid("MIRA_PROJECTS_METHOD", "POST");
        if (url.search) throw invalid();
        const body = await readJson(req, signal, ["format", "threads", "includeSources", "projects", "includePortfolioSources", "sourceNames", "sourcePaths", "saveAs", "destination", "selectedThreads"]);
        if (body.selectedThreads !== undefined && (head !== "projects" || typeof body.selectedThreads !== "boolean")) throw invalid();
        requireOwner(projects.exports.archive);
        return json(res, 200, await projects.exports.archive(head, safeId(second), body, signal)), true;
      }
      // Native file handoffs for source tokens.
      if (parts.length === 2 && head === "files" && ["open", "email", "location"].includes(second)) {
        claim(req);
        if (req.method !== "POST") throw invalid("MIRA_PROJECTS_METHOD", "POST");
        if (url.search) throw invalid();
        const body = await readJson(req, signal, second === "email" ? ["path", "subject"] : ["path"]);
        const path = stringField(body, "path", 1000);
        const result = second === "email" ? await files.email({ path, subject: stringField(body, "subject", 1000) }, signal) : await files.open({ path, ...(second === "location" ? { location:true } : {}) }, signal);
        return json(res, 200, result ?? { ok: true }), true;
      }
      // Ready artifact download stream.
      if (parts.length === 3 && head === "artifacts" && third === "download") {
        claim(req);
        if (req.method !== "GET" && req.method !== "HEAD") throw invalid("MIRA_PROJECTS_METHOD", "GET, HEAD");
        if (url.search) throw invalid();
        // R05-F: the exact lowercase UUID is decoder authority at the HTTP
        // boundary; uppercase/malformed/non-UUID never reach the owner.
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(second)) throw invalid("MIRA_PROJECTS_NOT_FOUND");
        const id = second;
        let lease;
        try {
          lease = await projects.artifacts.acquire(id, "download");
        } catch (error) {
          if (error?.code === "MIRA_ARTIFACT_NOT_FOUND") { json(res, 404, { error: { code: "MIRA_PROJECTS_NOT_FOUND", message: errors.MIRA_PROJECTS_NOT_FOUND[1] } }); return true; }
          throw error;
        }
        try {
          const cleaned = String(lease.fileName).replace(/[\u0000-\u001f\u007f"\\]/g, "_").split(/[\\/]/).pop() || "download";
          const ascii = cleaned.replace(/[^\x20-\x7e]/g, "").trim().replace(/\s+/g, "_").replace(/^\.+|\.+$/g, "") || "download";
          const extended = encodeURIComponent(String(lease.fileName)).replace(/'/g, "%27").replace(/\(/g, "%28").replace(/\)/g, "%29");
          // R05-G: only the recognized safe media types the owner's own
          // admission paths can emit project to their specific Content-Type;
          // any other syntactically valid type is application/octet-stream.
          const contentType = SAFE_MEDIA.has(lease.mediaType) ? lease.mediaType : "application/octet-stream";
          res.writeHead(200, {
            "content-type": contentType, "content-length": String(lease.bytes), "cache-control": "no-store", "x-content-type-options": "nosniff",
            "content-disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${extended}`,
          });
          if (req.method === "HEAD") { res.end(); return true; }
          const { createReadStream } = await import("node:fs");
          const stream = createReadStream("", { fd: lease.handle.fd, start: 0, autoClose: false });
          await new Promise((resolve, reject) => {
            stream.on("data", (chunk) => { if (!res.write(chunk)) stream.pause(); });
            res.on("drain", () => stream.resume());
            res.on("finish", () => { stream.destroy(); resolve(); });
            res.on("close", () => { if (!res.writableEnded) { stream.destroy(); reject(Object.assign(new Error("MIRA_PROJECTS_DOWNLOAD_ABORTED"), { code: "MIRA_PROJECTS_DOWNLOAD_ABORTED" })); } else { stream.destroy(); resolve(); } });
            stream.on("end", () => { if (!res.writableEnded) res.end(); });
            stream.on("error", (error) => { if (!res.destroyed) res.destroy(); reject(error); });
          });
        } finally { await lease.release(); }
        return true;
      }
      return false;
    } catch (error) {
      if (error?.code === "MIRA_PROJECTS_NOT_FOUND" && !matched) return false;
      if (error?.code === "MIRA_PROJECTS_METHOD") {
        if (!res.headersSent && !res.destroyed) {
          res.writeHead(405, { allow: error.allow ?? "GET", "content-type": "application/json", "cache-control": "no-store" });
          res.end(JSON.stringify({ error: { code: "MIRA_PROJECTS_METHOD", message: errors.MIRA_PROJECTS_METHOD[1] } }));
        }
        return true;
      }
      if (error?.code === "MIRA_PROJECTS_ORIGIN") { json(res, 403, { error: { code: "MIRA_PROJECTS_ORIGIN", message: errors.MIRA_PROJECTS_ORIGIN[1] } }); return true; }
      if (error?.code === "MIRA_PROJECTS_DOWNLOAD_ABORTED" || res.headersSent || res.destroyed) return true;
      const status = ownerStatus[error?.code] ?? ROUTE_STATUS[error?.code] ?? 500;
      const code = error?.code && (ownerStatus[error?.code] ?? ROUTE_STATUS[error?.code]) ? error.code : STATUS_CODE[status];
      json(res, status, { error: { code, message: errors[code]?.[1] ?? statusMessage(status, error?.code) } });
      return true;
    } finally {
      req.off("aborted", abort);
      res.off("close", abort);
      req.socket?.off("close", abort);
    }
  };
  return Object.freeze({ handle });
}
// R05-G: the closed recognized safe set is the union of the media types the
// artifact owner's own admission paths can emit (upload formats plus the
// export/document/image types); nothing else is ever projected verbatim.
const SAFE_MEDIA = new Set([...ATTACHMENT_FORMATS.values(), "application/zip", "application/gzip", "image/gif"]);
