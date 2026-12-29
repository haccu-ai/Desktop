// Chat import HTTP adapter (plan section 5): same origin only, under
// /_runtime/imports. Each route validates its request and calls the
// coordinator's method of the same name; nothing is decided here. Returns true
// once it answered, false when the path is not its route.
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
const JSON_LIMIT = 32 * 1024 * 1024;
const REPLACED_LIMIT = 16 * 1024 * 1024;
const ID = /^[0-9a-f-]{36}$/;
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const invalid = (code = "MIRA_CHAT_IMPORT_INPUT") => Object.assign(new Error(code), { code });

// code -> [status, the string key the interface shows, if it has one]
const ERRORS = Object.freeze({
  MIRA_CHAT_IMPORT_ORIGIN: [403], MIRA_CHAT_IMPORT_INPUT: [400], MIRA_CHAT_IMPORT_UNKNOWN_JOB: [404], MIRA_CHAT_IMPORT_METHOD: [405],
  MIRA_CHAT_IMPORT_BUSY: [409, "busy.text"], MIRA_CHAT_IMPORT_STALE: [409, "stale.text"], MIRA_CHAT_IMPORT_NOT_SCANNED: [409, "stale.text"],
  MIRA_CHAT_IMPORT_NOT_COMMITTED: [409, "stale.text"], MIRA_CHAT_IMPORT_NOT_LAST: [409, "stale.text"], MIRA_CHAT_IMPORT_ONE_APP: [400, "file.oneApp"],
  MIRA_CHAT_IMPORT_PATH: [400, "reason.damaged"], MIRA_CHAT_IMPORT_TOO_LARGE: [413, "reason.tooLarge"], MIRA_CHAT_IMPORT_JOB: [400, "reason.damaged"],
  MIRA_CHAT_IMPORT_CLOSED: [503], MIRA_CHAT_IMPORT_RETIRED: [503], MIRA_CHAT_IMPORT_CANCELLED: [409],
  MIRA_CHAT_IMPORT_LEDGER_UNKNOWN_JOB: [404], MIRA_CATALOG_NOT_FOUND: [404], MIRA_PROJECT_SCOPE_STALE: [409],
  MIRA_BACKUP_CHANGED: [409, "stale.text"], MIRA_BACKUP_TOO_LARGE: [413, "backup.tooLarge"], MIRA_BACKUP_SELECTION_INVALID: [400], MIRA_BACKUP_INPUT: [400], MIRA_CHAT_IMPORT_UNAVAILABLE: [503],
});
const PROJECT_CHOICES = new Set(["skip", "merge", "duplicate", "copy"]);
const CHAT_CHOICES = new Set(["duplicate", "overwrite", "skip"]);
const PRESENT = new Set(["same", "unassigned", "differs", "collision"]);
const KEPT_REASONS = new Set(["undo.continued", "undo.changed", "undo.filed", "undo.cantCheck", "undo.renamed", "undo.holdsYours"]);

const strings = (value, max = 100_000) => {
  if (!Array.isArray(value) || value.length > max || value.some((item) => typeof item !== "string" || !item || item.length > 512)) throw invalid();
  return value;
};
const closed = (value, keys) => { if (!plain(value) || Object.keys(value).some((key) => !keys.includes(key))) throw invalid(); return value; };
function receiptPage(page) {
  if (page === undefined) return undefined;
  closed(page, ["index", "version", "final"]);
  if (!Number.isSafeInteger(page.index) || page.index < 0 || page.version !== 1 || typeof page.final !== "boolean") throw invalid();
  return page;
}
const mapOf = (value, allowed) => {
  if (value === undefined) return undefined;
  if (!plain(value) || Object.values(value).some((item) => !allowed.has(item))) throw invalid();
  return value;
};

// The owner's grid (D17, O26), checked and in the shape the coordinator takes.
export function checkChoices(value) {
  const choices = closed(value ?? {}, ["mode", "portfolioName", "kinds", "excludedGroups", "projects", "unsorted", "memory", "chats", "present", "backup", "page", "confirmed"]);
  if (choices.excludedGroups !== undefined) strings(choices.excludedGroups);
  if (choices.confirmed !== undefined && (!Array.isArray(choices.confirmed) || choices.confirmed.some(id=>typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)))) throw invalid();
  if (choices.page !== undefined && !["projects", "portfolios", "sources", "personas", "chats"].includes(choices.page)) throw invalid();
  if (choices.mode !== undefined && !["straight", "newPortfolio"].includes(choices.mode)) throw invalid();
  if (choices.portfolioName !== undefined && (typeof choices.portfolioName !== "string" || choices.portfolioName.length > 200)) throw invalid();
  for (const key of ["unsorted", "memory"]) if (choices[key] !== undefined && typeof choices[key] !== "boolean") throw invalid();
  if (choices.kinds !== undefined) { closed(choices.kinds, ["projects", "unsorted", "memory"]); if (Object.values(choices.kinds).some((item) => typeof item !== "boolean")) throw invalid(); }
  const projects = mapOf(choices.projects, PROJECT_CHOICES);
  return { ...choices, ...(projects ? { projects: Object.fromEntries(Object.entries(projects).map(([key, item]) => [key, item === "duplicate" ? "copy" : item])) } : {}),
    ...(choices.chats ? { chats: mapOf(choices.chats, CHAT_CHOICES) } : {}), ...(choices.present ? { present: mapOf(choices.present, PRESENT) } : {}),
    ...(choices.backup !== undefined ? { backup: backupChoices(choices.backup) } : {}) };
}

// A backup's rows as the owner chose them (O28): the part holding each, its kind and id, and what to do.
const BACKUP_ACTIONS = new Set(["new", "merge", "duplicate", "overwrite", "skip"]);
const shortText = (item) => typeof item === "string" && item.length > 0 && item.length <= 512;
function backupChoices(value) {
  if (!Array.isArray(value) || value.length > 100_000) throw invalid();
  return value.map((row) => {
    closed(row, ["part", "kind", "id", "action", "documents"]);
    if (![row.part, row.kind, row.id].every(shortText) || !BACKUP_ACTIONS.has(row.action)) throw invalid();
    if (row.documents !== undefined && (!Array.isArray(row.documents) || row.documents.length > 100_000 || !row.documents.every(shortText))) throw invalid();
    return { part: row.part, kind: row.kind, id: row.id, action: row.action, ...(row.documents ? { documents: [...row.documents] } : {}) };
  });
}

const reasonRows = (value) => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 100_000) throw invalid();
  return value.map((row) => { closed(row, ["conversationId", "reason"]); if (typeof row.conversationId !== "string" || !row.conversationId || (row.reason !== undefined && !KEPT_REASONS.has(row.reason))) throw invalid(); return row; });
};

export function createChatImportHttp({ chatImport, port }) {
  if (!chatImport || typeof chatImport.createJob !== "function") throw invalid("MIRA_CHAT_IMPORT_UNAVAILABLE");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw invalid("MIRA_CHAT_IMPORT_UNAVAILABLE");
  const actualHost = `127.0.0.1:${port}`, actualOrigin = `http://127.0.0.1:${port}`;
  const json = (res, status, body) => {
    if (res.destroyed || res.writableEnded) return;
    if (status === 200 && res.req?.headers.accept === "application/x-ndjson" &&
        (body?.chats?.length > 50 || body?.recoverable?.length > 50 || body?.last?.conversationIds?.length > 50 ||
          Buffer.byteLength(JSON.stringify(body)) > REPLACED_LIMIT)) {
      res.writeHead(status, { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      void pipeline(Readable.from(chatImport.metadataPages(res.req.url, body)), res).catch(() => res.destroy());
      return;
    }
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    res.end(JSON.stringify(body));
  };
  const readJson = async (req, signal, allowed, limit = JSON_LIMIT) => {
    let bytes = 0;
    const chunks = [];
    for await (const chunk of req) { signal.throwIfAborted(); bytes += chunk.byteLength; if (bytes > limit) throw invalid("MIRA_CHAT_IMPORT_TOO_LARGE"); chunks.push(chunk); }
    if (!chunks.length) return {};
    let parsed;
    try { parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw invalid(); }
    return closed(parsed, allowed);
  };
  const jobOf = (value) => { if (typeof value !== "string" || !ID.test(value)) throw invalid("MIRA_CHAT_IMPORT_UNKNOWN_JOB"); return value; };
  const number = (value, required = true) => {
    if (value === null || value === undefined) { if (required) throw invalid(); return undefined; }
    if (!/^[0-9]{1,9}$/.test(value)) throw invalid();
    return Number(value);
  };

  // Back up everything (O3): the tick list, a job, the browser's batches, the save (progress as lines of JSON) and cancel.
  async function backupRoute({ req, res, rest, url, signal, allow, query }) {
    const [first, second] = rest;
    query(...(second === "browser" ? ["batch"] : []));
    if (rest.length === 0) {
      allow("POST");
      const body = await readJson(req, signal, ["selection", "begin", "part"], REPLACED_LIMIT);
      if (Object.keys(body).length === 1 && (body.begin === true || body.part)) return json(res, 200, await chatImport.createBackup(body, signal));
      if (Object.keys(body).length !== 1) throw invalid();
      if (!Array.isArray(body.selection)) throw invalid("MIRA_BACKUP_SELECTION_INVALID");
      return json(res, 200, await chatImport.createBackup(body.selection, signal));
    }
    if (first === "contents") { allow("GET"); return json(res, 200, { kinds: await chatImport.backupContents() }); }
    const id = jobOf(first);
    if (rest.length === 1) { allow("DELETE"); await chatImport.cancelBackup(id); return json(res, 200, { cancelled: true }); }
    if (second === "browser") {
      allow("PUT");
      const body = await readJson(req, signal, ["chats", "settings", "interfacePreferences", "reports", "part"], REPLACED_LIMIT);
      return json(res, 200, await chatImport.putBackupBrowser(id, number(url.searchParams.get("batch")), body));
    }
    allow("POST");
    const body = await readJson(req, signal, ["fileName"]);
    if (typeof body.fileName !== "string" || !/^[^\\/\0\r\n<>:"|?*]{1,240}\.tar\.gz$/u.test(body.fileName)) throw invalid();
    res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    const line = (value) => { if (!res.destroyed && !res.writableEnded) res.write(`${JSON.stringify(value)}\n`); };
    try { line({ done: await chatImport.saveBackupJob(id, { fileName: body.fileName, onProgress: (progress) => line({ progress }) }) }); }
    catch (error) { const known = ERRORS[error?.code]; line({ error: { code: known ? error.code : "MIRA_CHAT_IMPORT_FAILED", ...(known?.[1] ? { text: known[1] } : {}) } }); }
    res.end();
  }

  async function handle(req, res) {
    let url;
    try { url = new URL(req.url ?? "", "http://localhost"); } catch { return false; }
    if (url.protocol !== "http:" || url.hash) return false;
    const parts = url.pathname.split("/");
    if (parts[0] !== "" || parts[1] !== "_runtime" || !["imports", "backups"].includes(parts[2])) return false;
    const backups = parts[2] === "backups";
    const rest = parts.slice(3);
    if (rest.some((part) => !part || part === "." || part === ".." || part.includes("\0"))) return false;
    const [first, second] = rest;
    const known = backups
      ? rest.length === 0 || (rest.length === 1 && (first === "contents" || ID.test(first))) || (rest.length === 2 && ID.test(first) && ["browser", "save"].includes(second))
      : rest.length === 0 || (rest.length === 1 && (["apps", "last", "results"].includes(first) || ID.test(first))) ||
        (rest.length === 2 && ID.test(first) && ["site", "local", "files", "scan", "folders", "find", "commit", "chats", "confirm", "replaced", "settings", "undo", "done", "manifest", "map-setup", "downloads", "guide"].includes(second)) ||
        (rest.length === 3 && ID.test(first) && ((second==="site" && rest[2]==="signin") || (second==="local" && rest[2]==="take") || (second === "manifest" && ["link", "check"].includes(rest[2])) || (second === "undo" && ["start", "page"].includes(rest[2]))));
    if (!known) return false;

    const controller = new AbortController();
    const abort = () => controller.abort();
    req.on("aborted", abort);
    res.on("close", abort);
    req.socket?.on("close", abort);
    try {
      if (req.headers.host !== actualHost || (req.headers.origin !== undefined && req.headers.origin !== actualOrigin)) throw invalid("MIRA_CHAT_IMPORT_ORIGIN");
      const signal = controller.signal;
      const method = req.method;
      const allow = (...methods) => { if (!methods.includes(method)) throw Object.assign(invalid("MIRA_CHAT_IMPORT_METHOD"), { allow: methods.join(", ") }); };
      const query = (...names) => { for (const key of url.searchParams.keys()) if (!names.includes(key)) throw invalid(); };
      if (backups) return await backupRoute({ req, res, rest, url, signal, allow, query }), true;
      if (rest.length === 0) { allow("POST"); await readJson(req, signal, []); return json(res, 200, await chatImport.createJob()), true; }
      if (first === "apps") { allow("GET"); return json(res, 200, { apps: chatImport.apps() }), true; }
      if (first === "results") {
        allow("GET", "POST");
        const seen = method === "POST" ? strings((await readJson(req, signal, ["seen"])).seen) : [];
        return json(res, 200, { reports: await chatImport.settingResults(seen) }), true;
      }
      if (first === "last") { allow("GET"); return json(res, 200, { last: await chatImport.last() }), true; }
      const id = jobOf(first), token = req.headers["x-mira-undo"];
      if (rest.length === 1) {
        allow("DELETE"); query("rejected");
        await chatImport.cancel(id, url.searchParams.getAll("rejected").join() === "1");
        return json(res, 200, { cancelled: true }), true;
      }
      switch (second) {
        case "files": {
          allow("PUT"); query("path", "batchIndex", "map");
          const map = url.searchParams.has("map");
          if (map && (url.searchParams.getAll("map").join() !== "1" || url.searchParams.has("batchIndex"))) throw invalid();
          const path = url.searchParams.get("path");
          if (path === null) throw invalid();
          if (url.searchParams.has("batchIndex")) return json(res, 200, await chatImport.manifestChoice(id, number(url.searchParams.get("batchIndex")), path, req, signal)), true;
          return json(res, 200, await chatImport.addFile(id, path, req, map, signal)), true;
        }
        case "folders": {
          allow("POST"); query();
          const {reset=false} = await readJson(req,signal,["reset"]);
          if (typeof reset !== "boolean") throw invalid();
          return json(res,200,await chatImport.chooseFolder(id,reset,signal)),true;
        }
        case "find": {
          allow("POST"); query();
          const {confirmed} = checkChoices(await readJson(req,signal,["confirmed"],REPLACED_LIMIT));
          return json(res,200,await chatImport.find(id,signal,confirmed)),true;
        }
        case "scan": {
          allow("POST"); query();
          const { skipMap = false, backupOnly = false } = await readJson(req, signal, ["skipMap", "backupOnly"]);
          if (typeof skipMap !== "boolean" || typeof backupOnly !== "boolean" || (skipMap && backupOnly)) throw invalid();
          return json(res, 200, await chatImport.scan(id, skipMap, backupOnly, signal)), true;
        }
        case "commit": {
          allow("POST"); query();
          const input = await readJson(req, signal, ["previewId", "choices", "part"], REPLACED_LIMIT);
          const decoded = chatImport.selectionBody(chatImport.job(id).job, id, input);
          if (decoded === null) return json(res, 200, { pending: true }), true;
          const body = closed(decoded, ["previewId", "choices"]);
          if (!Number.isInteger(body.previewId)) throw invalid();
          return json(res, 200, await chatImport.commit(id, { previewId: body.previewId, choices: checkChoices(body.choices) })), true;
        }
        case "chats": {
          allow("GET"); query("batch", "piece");
          const found = await chatImport.batch(id, number(url.searchParams.get("batch")), number(url.searchParams.get("piece"), false));
          if (!found) throw invalid();
          return json(res, 200, found), true;
        }
        case "confirm": {
          allow("POST"); query();
          const body = await readJson(req, signal, ["conversationIds"]);
          return json(res, 200, await chatImport.confirm(id, strings(body.conversationIds))), true;
        }
        case "replaced": {
          if (method === "GET") {
            query("batch", "piece");
            const found = await chatImport.replaced(id, number(url.searchParams.get("batch")), number(url.searchParams.get("piece"), false), token);
            if (!found) throw invalid();
            return json(res, 200, found), true;
          }
          allow("POST"); query("batch");
          const body = await readJson(req, signal, ["chats", "part"], REPLACED_LIMIT);
          if (!body.part) {
            if (!Array.isArray(body.chats) || body.chats.length > 50) throw invalid();
            for (const row of body.chats) closed(row, ["conversationId", "export"]);
          }
          return json(res, 200, await chatImport.saveReplaced(id, body, number(url.searchParams.get("batch"), false))), true;
        }
        // The window's settings before a restore wrote them, and as restored (O28).
        case "settings": {
          if (method === "GET") { query(); return json(res, 200, { saved: await chatImport.replacedSettings(id, token) }), true; }
          allow("POST"); query();
          const body = await readJson(req, signal, ["before", "restored"], REPLACED_LIMIT);
          return json(res, 200, await chatImport.saveReplacedSettings(id, { before: body.before ?? null, restored: body.restored ?? null })), true;
        }
        case "undo": {
          if (rest[2] === "page") {
            allow("GET"); query("batch");
            return json(res, 200, chatImport.undoPage(id, number(url.searchParams.get("batch")), token)), true;
          }
          query();
          if (rest[2] === "start") {
            allow("POST");
            const {resume = false} = await readJson(req, signal, ["resume"]);
            const requestId = req.headers["x-mira-undo-request"];
            if (typeof resume !== "boolean" || (resume && !requestId)) throw invalid();
            if (requestId !== undefined && !ID.test(requestId)) throw invalid();
            return json(res, 200, await chatImport.claimUndo(id, requestId, resume)), true;
          }
          if (method === "DELETE") return json(res, 200, chatImport.cancelUndo(id, token)), true;
          allow("POST");
          const body = await readJson(req, signal, ["revision", "removed", "kept", "restored", "keptReplaced", "keptSettings", "page"], REPLACED_LIMIT);
          return json(res, 200, await chatImport.undo(id, { page: receiptPage(body.page), revision: body.revision, removed: body.removed === undefined ? [] : strings(body.removed), restored: body.restored === undefined ? [] : strings(body.restored),
            kept: reasonRows(body.kept), keptReplaced: reasonRows(body.keptReplaced), keptSettings: body.keptSettings === undefined ? [] : strings(body.keptSettings) }, token)), true;
        }
        // An export's manifest and the Downloads folder (D18), and the import's guide links (D19).
        case "map-setup": { allow("GET"); query(); return json(res, 200, await chatImport.mapSetup(id, signal)), true; }
        case "manifest": {
          if (rest.length === 2) { allow("GET"); query(); return json(res, 200, await chatImport.manifest(id, signal)), true; }
          allow("POST"); query();
          if (rest[2] === "link") {
            const body = await readJson(req, signal, ["batchIndex","automatic"]);
            if (!Number.isInteger(body.batchIndex) || body.batchIndex < 0) throw invalid();
            return json(res, 200, await chatImport.manifestLink(id, body.batchIndex, signal, body.automatic === true)), true;
          }
          const body = await readJson(req, signal, ["automatic"]);
          return json(res, 200, await chatImport.manifestCheck(id, signal, body.automatic === true)), true;
        }
        case "downloads": { allow("POST"); query(); await readJson(req, signal, []); await chatImport.downloads(id, signal); return json(res, 200, { opened: true }), true; }
        case "site": {
          allow("POST"); query();
          const keys=rest.length===2?["origin"]:["origin","email","password"];
          const body=await readJson(req,signal,keys);
          if(!keys.every(k=>typeof body[k]==="string" && body[k].length)) throw invalid();
          const stream = rest[2] === "signin" && req.headers.accept === "application/x-ndjson";
          const progress = value => {
            if (res.destroyed || res.writableEnded) return;
            if (!res.headersSent) res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-content-type-options": "nosniff" });
            res.write(JSON.stringify({ progress: value }) + "\n");
          };
          const result = await chatImport.site(id, body, signal, stream ? progress : undefined);
          if (res.headersSent) res.end(JSON.stringify({ done: result }) + "\n");
          else json(res, 200, result);
          return true;
        }
        case "local": {
          allow("POST"); query();
          const body=await readJson(req,signal,rest.length===2?[]:["app","account","inspect","ids"]);
          if(rest.length===3 && (!shortText(body.app)||(body.inspect!==undefined&&typeof body.inspect!=="boolean")||(body.account!==undefined&&!shortText(body.account)))) throw invalid();
          return json(res,200,await chatImport.local(id,body,signal)),true;
        }
        case "guide": {
          allow("POST"); query();
          const body = await readJson(req, signal, ["target","origin"]);
          if (Object.hasOwn(body,"origin")!==["openwebui-site","openwebui-folders"].includes(body.target)) throw invalid();
          if (typeof body.target !== "string") throw invalid();
          return json(res, 200, await chatImport.guide(id, body.target, signal, body.origin)), true;
        }
        case "done": {
          allow("POST"); query();
          const body = await readJson(req, signal, ["counts", "page"], REPLACED_LIMIT);
          const counts = closed(body.counts ?? {}, ["written", "failed", "resumed"]);
          if (counts.resumed !== undefined) strings(counts.resumed);
          if (counts.written !== undefined) strings(counts.written);
          if (counts.failed !== undefined) {
            if (!Array.isArray(counts.failed) || counts.failed.length > 100_000) throw invalid();
            for (const row of counts.failed) closed(row, ["sourceId", "conversationId", "reason"]);
          }
          return json(res, 200, await chatImport.done(id, counts, receiptPage(body.page))), true;
        }
        default: return false;
      }
    } catch (error) {
      if (res.headersSent && second === "site" && !res.destroyed && !res.writableEnded)
        res.end(JSON.stringify({ done: { reason: "reason.cantRead" } }) + "\n");
      if (res.headersSent || res.destroyed) return true;
      if (error?.code === "MIRA_CHAT_IMPORT_METHOD") { res.writeHead(405, { allow: error.allow ?? "GET", "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify({ error: { code: error.code } })); return true; }
      const known = ERRORS[error?.code];
      const [status, key] = known ?? [500];
      json(res, status, { error: { code: known ? error.code : "MIRA_CHAT_IMPORT_FAILED", ...(key ? { text: key } : {}), ...(error?.reason ? { text: error.reason } : {}) } });
      return true;
    } finally {
      req.off("aborted", abort);
      res.off("close", abort);
      req.socket?.off("close", abort);
    }
  }
  return Object.freeze({ handle });
}
