// Role Manager HTTP (G2-R1, G3).  Owns /_runtime/roles, /_runtime/acceleration
// and /_runtime/media-capabilities; delegates any separately bound frozen
// context/reasoning path handlers (contextPolicy, reasoning) in that order.
// contextPolicy/reasoning are null or async (req,res,{port,signal}) => boolean
// (true once that handler responded; false means the path is not theirs).
import { decodeTargetIdentity } from "../lib/model-target-identity.mjs";
const ROLES = "/_runtime/roles";
const ACCELERATION = "/_runtime/acceleration";
const MEDIA = "/_runtime/media-capabilities";
const DICTATION = "/_runtime/dictation";
const M4A = "/_runtime/attachments/m4a";
const SPECIALIST_IDS = Object.freeze(["image-understanding", "transcription-asr", "image-generation"]);
const PROJECTION_IDS = Object.freeze(["primary-conversation", "speculative-acceleration"]);
const errors = Object.freeze({
  MIRA_ROLE_INPUT_INVALID: [400, "Invalid role settings."],
  MIRA_ROLE_STALE: [409, "Role settings changed. Refresh and try again."],
  SPECIALIST_BUSY: [409, "A specialist operation is still running."],
  MIRA_ROLE_UNAVAILABLE: [503, "Role settings are unavailable."],
  MIRA_ACCELERATION_UNAVAILABLE: [409, "Acceleration is unavailable for this configuration."],
  MIRA_ROLE_UNKNOWN: [404, "Unknown role."],
  MIRA_ROLE_METHOD: [405, "This role operation is unavailable."],
  MIRA_ROLE_ORIGIN: [403, "The request origin is not permitted"],
});
// The canonical target owners report their own typed target-unavailable
// errors; the Role Manager boundary normalizes them to the selected stale
// outcome (409 refresh-and-retry), never a generic 503 unavailable.
const mirror = Object.freeze({ MIRAGE_STALE: "MIRA_ROLE_STALE", MIRAGE_REQUEST_INVALID: "MIRA_ROLE_INPUT_INVALID", MIRAGE_BUSY: "SPECIALIST_BUSY", PROVIDER_TARGET_UNAVAILABLE: "MIRA_ROLE_STALE", MIRA_LOCAL_TARGET_UNAVAILABLE: "MIRA_ROLE_STALE" });
const invalid = (status = 400) => Object.assign(new Error("MIRA_ROLE_INPUT_INVALID"), { code: "MIRA_ROLE_INPUT_INVALID", bodyStatus: status });
const reply = (res, status, body) => {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(JSON.stringify(body));
};
const fail = (res, failure) => {
  let code = failure?.code;
  if (code && Object.hasOwn(mirror, code)) code = mirror[code];
  if (!code || !Object.hasOwn(errors, code)) code = "MIRA_ROLE_UNAVAILABLE";
  const [status, message] = errors[code];
  reply(res, code === "MIRA_ROLE_INPUT_INVALID" && failure?.bodyStatus === 413 ? 413 : status, { error: { code, message } });
};
const methodError = () => Object.assign(new Error("MIRA_ROLE_METHOD"), { code: "MIRA_ROLE_METHOD" });
const originError = () => Object.assign(new Error("MIRA_ROLE_ORIGIN"), { code: "MIRA_ROLE_ORIGIN" });
async function body(req, limit, keys, optionalKey) {
  if (limit && !/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) throw invalid();
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > limit) throw invalid(limit ? 413 : 400);
    chunks.push(chunk);
  }
  if (!limit) return undefined;
  let value;
  try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); } catch { throw invalid(); }
  if (!value || Array.isArray(value) || typeof value !== "object") throw invalid();
  if (optionalKey && Object.hasOwn(value, optionalKey)) keys = [...keys, optionalKey];
  if (Object.keys(value).sort().join(",") !== [...keys].sort().join(",")) throw invalid();
  return value;
}
const hex64 = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const natural = (value) => Number.isSafeInteger(value) && value >= 0;
export async function handleRoleHttp(req, res, { roles, contextPolicy = null, reasoning = null, port, page = null }) {
  let url;
  try { url = new URL(req.url, "http://localhost"); } catch { return false; }
  // R06-A: ownership is split before any listener allocation.  The direct
  // role paths are owned by this handler; the frozen context-budget and
  // reasoning delegate paths are classified by their exact pathname and only
  // the owning delegate is invoked with one request-lifecycle signal.  Any
  // other path returns false immediately with zero listener operations.
  let owner = null;
  if (url.pathname === ROLES || url.pathname.startsWith(ROLES + "/") || url.pathname === ACCELERATION || url.pathname === MEDIA || url.pathname === DICTATION || url.pathname === M4A) owner = "direct";
  else if (url.pathname === "/_runtime/context-budget" && typeof contextPolicy === "function") owner = "contextPolicy";
  else if ((url.pathname === "/_runtime/reasoning-capabilities" || url.pathname === "/_runtime/reasoning-capabilities/migrate") && typeof reasoning === "function") owner = "reasoning";
  if (!owner) return false;
  const controller = new AbortController();
  const abort = () => controller.abort();
  req.once("aborted", abort);
  res.once("close", abort);
  req.socket?.once("close", abort);
  try {
    if (req.aborted || res.destroyed) controller.abort();
    if (owner !== "direct") {
      const handler = owner === "contextPolicy" ? contextPolicy : reasoning;
      let handled = false;
      try { handled = Boolean(await handler(req, res, { port, signal: controller.signal })); } catch { handled = res.writableEnded; }
      return handled || res.writableEnded;
    }
  const origin = `http://127.0.0.1:${port}`;
  if (req.headers.host !== `127.0.0.1:${port}` || (req.headers.origin !== undefined && req.headers.origin !== origin)) {
    fail(res, originError());
    return true;
  }
    const options = { signal: controller.signal };
    if (url.pathname === DICTATION || url.pathname === M4A) {
      if (req.method !== "POST") throw methodError();
      if (url.search || req.headers.origin !== origin) throw originError();
      if (!page || req.headers["x-mira-incarnation"] !== page.incarnationId || req.headers["x-mira-ui-revision"] !== page.uiRevision) throw Object.assign(new Error("MIRA_ROLE_STALE"), { code: "MIRA_ROLE_STALE" });
      if (req.headers["content-type"] !== "application/octet-stream") throw invalid();
      const chunks = []; let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > 16 * 1048576) throw invalid(413);
        chunks.push(chunk);
      }
      if (!size) throw invalid();
      controller.signal.throwIfAborted();
      // Convert locally before the stock composer sees the file. Unlike dictation
      // this must never contact a model or start a transcription on attachment.
      if (url.pathname === M4A) {
        const wav = await roles.normalizeM4aDraft(Buffer.concat(chunks), controller.signal);
        controller.signal.throwIfAborted();
        res.writeHead(200, { "content-type": "audio/wav", "cache-control": "no-store", "x-content-type-options": "nosniff" });
        res.end(wav);
        return true;
      }
      if (!roles?.transcribeDraft) throw Object.assign(new Error("MIRA_ROLE_UNAVAILABLE"), { code: "MIRA_ROLE_UNAVAILABLE" });
      const identity = req.headers["x-mira-model-identity"];
      if (identity !== undefined && !decodeTargetIdentity(identity)) throw invalid();
      const result = await roles.transcribeDraft(Buffer.concat(chunks), controller.signal, identity);
      controller.signal.throwIfAborted();
      reply(res, 200, result); return true;
    }
    if (url.pathname === ROLES || url.pathname.startsWith(ROLES + "/")) {
      const parts = url.pathname === ROLES ? [] : url.pathname.slice(ROLES.length + 1).split("/").map((part) => {
        let decoded;
        try { decoded = decodeURIComponent(part); } catch { throw invalid(); }
        if (!/^[a-zA-Z0-9_-]+$/.test(decoded) || !decoded) throw invalid();
        return decoded;
      });
      if (!parts.length) {
        if (req.method !== "GET") throw methodError();
        if (url.hash) throw invalid();
        // Zero query parameters or exactly one model parameter (G2-R3):
        // one nonempty identity of at most 8192 UTF-8 bytes; duplicates and
        // unknown query keys are rejected.
        const params = [...url.searchParams.entries()];
        if (params.length !== 0 && (params.length !== 1 || params[0][0] !== "model" ||
            !params[0][1] || Buffer.byteLength(params[0][1], "utf8") > 8192)) throw invalid();
        await body(req, 0);
        controller.signal.throwIfAborted();
        if (!roles) throw Object.assign(new Error("MIRA_ROLE_UNAVAILABLE"), { code: "MIRA_ROLE_UNAVAILABLE" });
        reply(res, 200, await roles.snapshot({ modelIdentity: params.length === 1 ? params[0][1] : null }));
        return true;
      }
      if (parts.length !== 1 || req.method !== "PUT") throw methodError();
      if (parts[0] === "helpers") {
        if (req.headers.origin !== origin || url.search) throw originError();
        if (!page || req.headers["x-mira-incarnation"] !== page.incarnationId ||
            req.headers["x-mira-ui-revision"] !== page.uiRevision) throw Object.assign(new Error("MIRA_ROLE_STALE"), {code:"MIRA_ROLE_STALE"});
        const value = await body(req, 16384, ["expectedRevision","modelIdentity","version","choices","prefer"],"onlyHere");
        reply(res,200,await roles.update("helpers",value,controller.signal));
        return true;
      }
      if (parts[0] === "image-options") {
        if (req.headers.origin !== origin || url.search) throw originError();
        const value = await body(req, 512, ["aspectRatio", "size"]);
        await roles.update("image-options", value, controller.signal);
        reply(res, 200, {}); return true;
      }
      if (PROJECTION_IDS.includes(parts[0])) throw methodError();
      if (!SPECIALIST_IDS.includes(parts[0])) {
        reply(res, 404, { error: { code: "MIRA_ROLE_UNKNOWN", message: errors.MIRA_ROLE_UNKNOWN[1] } });
        return true;
      }
      const value = await body(req, 32768, ["expectedRevision", "optionId"], "modelIdentity");
      if (Object.hasOwn(value,"modelIdentity") && !decodeTargetIdentity(value.modelIdentity)) throw invalid();
      if (!natural(value.expectedRevision) || (value.optionId !== "unassigned" && !/^[a-f0-9]{64}$/.test(value.optionId))) throw invalid();
      controller.signal.throwIfAborted();
      if (!roles) throw Object.assign(new Error("MIRA_ROLE_UNAVAILABLE"), { code: "MIRA_ROLE_UNAVAILABLE" });
      reply(res, 200, await roles.update(parts[0], value, options.signal));
      return true;
    }
    if (url.pathname === ACCELERATION) {
      if (req.method !== "PUT") throw methodError();
      if (url.search || url.hash) throw invalid();
      const value = await body(req, 32768, ["targetKey", "expectedSelectionDigest", "expectedGeneration", "expectedRevision", "enabled"]);
      if (!hex64(value.targetKey) || !hex64(value.expectedSelectionDigest) || !natural(value.expectedGeneration) || !natural(value.expectedRevision) || typeof value.enabled !== "boolean") throw invalid();
      controller.signal.throwIfAborted();
      if (!roles) throw Object.assign(new Error("MIRA_ROLE_UNAVAILABLE"), { code: "MIRA_ROLE_UNAVAILABLE" });
      reply(res, 200, await roles.updateAcceleration(value, options.signal));
      return true;
    }
    if (req.method !== "GET") throw methodError();
    // G2-R3: the media-capabilities query carries exactly one nonempty
    // target identity; an empty model= is rejected, never mapped to null.
    const params = [...url.searchParams.entries()];
    if (params.length !== 1 || params[0][0] !== "model" || !params[0][1]) throw invalid();
    if (Buffer.byteLength(params[0][1], "utf8") > 8192) throw invalid();
    await body(req, 0);
    controller.signal.throwIfAborted();
    if (!roles) throw Object.assign(new Error("MIRA_ROLE_UNAVAILABLE"), { code: "MIRA_ROLE_UNAVAILABLE" });
    reply(res, 200, await roles.mediaCapabilities(params[0][1], options.signal));
    return true;
  } catch (failure) {
    if (failure?.bodyStatus && !res.headersSent) res.setHeader("connection", "close");
    fail(res, failure);
    return true;
  } finally {
    req.off("aborted", abort);
    res.off("close", abort);
    req.socket?.off("close", abort);
  }
}
