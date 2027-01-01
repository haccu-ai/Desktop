// C-R14/C-R6 — conversation HTTP shim (S-UI-HOST boundary). Decodes the frozen
// same-origin wire shapes once and delegates to the closed
// conversationProduct.http handle and the C-R6 stream-continuity owner. Domain
// reservations, target acquisition, media preparation and semantic dispatch
// stay in the plugin. Returns false only when the path is not owned; for an
// owned path it completes/rejects the response (unsupported methods are 405,
// never a fall-through to native llama).
const MAX_WIRE_ID_BYTES = 8706; // C-R14: the original bounded x-conversation-id
const MAX_ID_BYTES = 512;
const MAX_COMPLETION_BYTES = 32 * 1024 * 1024;
const MAX_SMALL_BODY_BYTES = 1024 * 1024;
const MAX_LOOKUP_IDS = 8192;
const MAX_JSON_DEPTH = 64;
const RECEIPT_FIELDS = ["coordinatorId", "conversationId", "outputAssistantId", "receiptParentId", "snapshotId", "triggerUserId", "version"];
const SAFE_STATUS = new Set([400, 403, 404, 405, 409, 413, 415, 429, 500, 503]);
const DATA_IMAGE = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]*={0,2})$/;
const UNSIGNED_INT = /^(0|[1-9][0-9]*)$/;
const fail = (code, status) => Object.assign(new Error(code), { code, status });
const utf8Bytes = (value) => Buffer.byteLength(value, "utf8");
const bounded = (value, limit = MAX_ID_BYTES) => typeof value === "string" && value.length > 0 && utf8Bytes(value) <= limit;
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// Bounded JSON: raw depth scan (string-aware) within the byte limit, then parse.
function boundedJson(text, limit) {
  if (utf8Bytes(text) > limit) throw fail("MIRA_CONVERSATION_TOO_LARGE", 413);
  let depth = 0, inString = false, escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") { if (++depth > MAX_JSON_DEPTH) throw fail("MIRA_CONVERSATION_INPUT_INVALID", 400); }
    else if (ch === "}" || ch === "]") depth -= 1;
  }
  if (inString || escaped || depth !== 0) throw fail("MIRA_CONVERSATION_INPUT_INVALID", 400);
  try { return JSON.parse(text); } catch { throw fail("MIRA_CONVERSATION_INPUT_INVALID", 400); }
}
async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw fail("MIRA_CONVERSATION_TOO_LARGE", 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function decodeJsonBody(req, limit, closedKeys) {
  if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw fail("MIRA_CONVERSATION_MEDIA_TYPE", 415);
  return readBody(req, limit).then((bytes) => {
    const value = boundedJson(bytes.toString("utf8"), limit);
    if (!plain(value)) throw fail("MIRA_CONVERSATION_INPUT_INVALID", 400);
    if (closedKeys && Object.keys(value).sort().join(",") !== [...closedKeys].sort().join(",")) throw fail("MIRA_CONVERSATION_INPUT_INVALID", 400);
    return value;
  });
}
// Duplicate identity headers are rejected, never folded (Node returns arrays).
function singleHeader(req, name) {
  const value = req.headers[name];
  if (Array.isArray(value)) throw fail("MIRA_CONVERSATION_IDENTITY_INVALID", 400);
  return typeof value === "string" && value.length > 0 ? value : null;
}
function jsonReply(res, status, value) {
  if (res.writableEnded) return;
  const bytes = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": String(bytes.length),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(bytes);
}
const LARGER_CONTEXT_MESSAGE = "This chat needs a model with a larger context to continue.";
// Bounded safe error projection: code/message only, no raw stack, key, path or
// tool body. An internal unexpected failure is the fixed 500 projection.
function safeError(res, error) {
  if (process.env.MIRA_DEBUG_CATWRITES) console.log("CHAT-ERR " + (error?.code || error?.name || "unknown") + " :: " + String(error.stack || error).split("\n").slice(0, 8).join(" || "));
  const status = SAFE_STATUS.has(error?.status) ? error.status : 500;
  const code = status === 500 || typeof error?.code !== "string" ? "MIRA_CONVERSATION_FAILED" : error.code;
  const historyError = ["MIRA_CANCELLATION_HISTORY_INVALID", "MIRA_CANCELLED_DELIVERY_INVALID", "MIRA_HISTORY_REALIZATION_INCOMPLETE"].includes(code);
  const larger = code === "MIRA_SUBMISSION_CONTEXT_UNFIT" && status === 409;
  const message = larger ? LARGER_CONTEXT_MESSAGE : code === "MIRA_PERSONA_MODEL_CHANGED" ? error.message : historyError
    ? "HACCU Desktop couldn’t reopen this chat safely. Copy your message into a new chat and send it there."
    : status === 500 ? "The conversation could not be completed." : code;
  jsonReply(res, status, { error: { code, message } });
}
function resolveWireId(req, body) {
  const header = singleHeader(req, "x-conversation-id");
  const fromBody = plain(body) && typeof body.conversation_id === "string" && body.conversation_id ? body.conversation_id : null;
  if (header !== null && fromBody !== null && header !== fromBody) throw fail("MIRA_CONVERSATION_IDENTITY_INVALID", 400);
  const wireId = header ?? fromBody;
  if (!bounded(wireId, MAX_WIRE_ID_BYTES)) throw fail("MIRA_CONVERSATION_IDENTITY_INVALID", 400);
  return wireId;
}
// T02: read once from x-stock-mcp-timeout-ms; positive safe integer or default.
function readStockTimeout(req) {
  const value = singleHeader(req, "x-stock-mcp-timeout-ms");
  if (value === null) return undefined; // the owner applies the selected default
  if (!UNSIGNED_INT.test(value)) throw fail("MIRA_CONVERSATION_TIMEOUT_INVALID", 400);
  const timeout = Number(value);
  if (!Number.isSafeInteger(timeout) || timeout <= 0) throw fail("MIRA_CONVERSATION_TIMEOUT_INVALID", 400);
  return timeout;
}
// G3 media wire conversion from the trigger user message: image_url data URIs
// become mirabile image parts; text and input_audio pass through. The trigger
// message is located through the snapshot node's requestIndex, never guessed.
function extractMedia(body, snapshot) {
  const messages = plain(body) ? body.messages : null;
  if (!Array.isArray(messages) || !plain(snapshot) || !Array.isArray(snapshot.nodes) || !bounded(snapshot.triggerUserId)) return Object.freeze([]);
  const node = snapshot.nodes.find((candidate) => plain(candidate) && candidate.id === snapshot.triggerUserId && Number.isInteger(candidate.requestIndex));
  const message = node ? messages[node.requestIndex] : null;
  const content = plain(message) ? message.content : null;
  if (!Array.isArray(content)) return Object.freeze([]);
  const parts = [];
  for (const part of content) {
    if (plain(part) && Object.keys(part).sort().join(",") === "text,type" && part.type === "text" && typeof part.text === "string") {
      parts.push(Object.freeze({ type: "text", text: part.text }));
    } else if (plain(part) && Object.keys(part).sort().join(",") === "image_url,type" && part.type === "image_url"
      && plain(part.image_url) && Object.keys(part.image_url).length === 1 && typeof part.image_url.url === "string") {
      const match = DATA_IMAGE.exec(part.image_url.url);
      if (!match) throw fail("MIRA_CONVERSATION_MEDIA_INVALID", 400);
      parts.push(Object.freeze({ type: "image", data: match[2], mimeType: match[1] }));
    } else if (plain(part) && Object.keys(part).sort().join(",") === "input_audio,type" && part.type === "input_audio"
      && plain(part.input_audio) && Object.keys(part.input_audio).sort().join(",") === "data,format"
      && typeof part.input_audio.data === "string" && ["wav", "mp3"].includes(part.input_audio.format)) {
      parts.push(Object.freeze({ type: "input_audio", input_audio: Object.freeze({ data: part.input_audio.data, format: part.input_audio.format }) }));
    } else {
      throw fail("MIRA_CONVERSATION_MEDIA_INVALID", 400);
    }
  }
  return Object.freeze(parts);
}
function streamQuery(url, allowFrom) {
  const names = [...url.searchParams.keys()];
  const allowed = allowFrom ? new Set(["conv_id", "from"]) : new Set(["conv_id"]);
  if (!names.includes("conv_id") || names.length !== new Set(names).size || names.some((name) => !allowed.has(name)))
    throw fail("MIRA_STREAM_QUERY_INVALID", 400);
  const convId = url.searchParams.get("conv_id");
  if (!bounded(convId, MAX_WIRE_ID_BYTES)) throw fail("MIRA_STREAM_QUERY_INVALID", 400);
  let from = 0; // absent from means 0
  if (allowFrom && names.includes("from")) {
    const raw = url.searchParams.get("from");
    if (!UNSIGNED_INT.test(raw) || !Number.isSafeInteger(Number(raw))) throw fail("MIRA_STREAM_OFFSET_INVALID", 400);
    from = Number(raw);
  }
  return { convId, from };
}
// Narrowing headers narrow a read; they never mint effects or authority.
function narrowStream(req, described) {
  const token = singleHeader(req, "x-turn-token");
  if (token !== null && token !== described.turnToken) throw fail("MIRA_STREAM_MISMATCH", 409);
  const segment = singleHeader(req, "x-mira-stream-id");
  if (segment !== null && segment !== described.segmentId) throw fail("MIRA_STREAM_MISMATCH", 409);
}
function attachOrThrow(continuity, handle, from, req, res) {
  const attached = continuity.attach({ handle, from, req, res });
  if (attached.status !== 200) throw Object.assign(new Error(attached.code ?? "MIRA_CONVERSATION_FAILED"), { code: attached.code, status: attached.status });
  return attached;
}

export function createConversationHttp({ conversation, continuity, hostShield, actions, assertIncarnation, retirementSignal, guard }) {
  if (!conversation || !continuity || !hostShield || !actions
    || typeof assertIncarnation !== "function" || typeof guard !== "function"
    || !(retirementSignal instanceof AbortSignal)
    || !["admitFresh", "prepareContinuation", "readToolInventory", "listManagedTools", "listNativeTools", "claim", "executeLlama", "executeManaged", "cancel", "acknowledge"]
      .every((name) => typeof conversation[name] === "function")
    || !["start", "append", "attach", "detach", "finish", "describe", "lookup", "cancel", "forget", "beginRetire", "quiesce"]
      .every((name) => typeof continuity[name] === "function")
    || typeof hostShield.captureConversationAccess !== "function" || typeof actions.run !== "function") {
    throw new TypeError("MIRA_CONVERSATION_HTTP_DEPENDENCY_INVALID");
  }
  // C-R14 step 4: attach at 0, then the final pre-start check, then start
  // exactly once. A precommit disconnect after the capability exists cancels;
  // after headers are written it terminates the segment without a second JSON.
  const attachAndStart = async (req, res, capability) => {
    let started = false, sseStarted = false;
    const onPrecommitAbort = () => {
      if (started || sseStarted) return;
      void capability.cancel("precommit-aborted").catch(() => {});
    };
    req.once("aborted", onPrecommitAbort);
    res.once("close", onPrecommitAbort);
    const removePrecommit = () => { req.removeListener("aborted", onPrecommitAbort); res.removeListener("close", onPrecommitAbort); };
    try {
      // Real transport bytes, not a model delta: flush the admitted stream
      // before prompt processing. Retain the comment in the same byte log so
      // the vendor visibility/reconnect path resumes at the correct offset.
      if (!continuity.append(capability.stream, Buffer.from(": connected\n\n"))) throw fail("MIRA_STREAM_UNKNOWN", 409);
      attachOrThrow(continuity, capability.stream, 0, req, res);
      sseStarted = true;
      removePrecommit(); // the disconnect listener is not used after dispatch
      // Final pre-start check: actual disconnect or retirement cancels without prompt.
      if (req.aborted || res.destroyed || retirementSignal.aborted) {
        await capability.cancel("precommit-aborted").catch(() => {});
        return;
      }
      capability.start(); // synchronous, once-only, never an untracked rejection
      started = true;
    } catch (error) {
      removePrecommit();
      if (sseStarted) {
        if (!started) await capability.cancel("precommit-aborted").catch(() => {});
        return; // headers already written: terminate the segment truthfully
      }
      await capability.cancel("stream-attach-failed").catch(() => {});
      throw error;
    }
  };
  const handleFresh = async (req, res, body) => {
    const wireId = resolveWireId(req, body);
    const browserConversationId = singleHeader(req, "x-mira-browser-conversation-id");
    if (!bounded(browserConversationId)) throw fail("MIRA_CONVERSATION_IDENTITY_INVALID", 400);
    const stockMcpTimeout = readStockTimeout(req);
    const media = extractMedia(body, body.__mira_browser_path_v1);
    const personas = Array.isArray(body.persona_ids) ? body.persona_ids : [];
    const precommit = new AbortController();
    const onPrecommitAbort = () => precommit.abort();
    req.once("aborted", onPrecommitAbort);
    res.once("close", onPrecommitAbort);
    try {
      if (req.aborted || res.destroyed) precommit.abort();
      const signal = AbortSignal.any([retirementSignal, precommit.signal]);
      const capability = await conversation.admitFresh({
        wireId, conversationId: browserConversationId, personas, body, media, stockMcpTimeout,
      }, signal, subject => actions.run("access_capture", subject, signal,
        action => hostShield.captureConversationAccess(action, subject)));
      if (capability.canSteer) res.setHeader("x-mira-steering", "tool-boundary");
      await attachAndStart(req, res, capability);
    } finally {
      // R03-I: remove the disconnect listeners once handoff/attachment
      // settles; later SSE reader detachment does not abort a committed run.
      req.removeListener("aborted", onPrecommitAbort);
      res.removeListener("close", onPrecommitAbort);
    }
  };
  const handleContinuation = async (req, res, body) => {
    const wireId = resolveWireId(req, body);
    const turnToken = singleHeader(req, "x-turn-token");
    if (!bounded(turnToken)) throw fail("MIRA_CONVERSATION_IDENTITY_INVALID", 400);
    readStockTimeout(req); // well-formed when present; a live continuation cannot replace it
    const precommit = new AbortController();
    const onPrepareAbort = () => precommit.abort();
    req.once("aborted", onPrepareAbort);
    res.once("close", onPrepareAbort);
    let prepared;
    try {
      prepared = await conversation.prepareContinuation({
        wireId, turnToken, streamId: 0, // run-local presentation segment ordinal; binding is wireId+turnToken
        body, signal: precommit.signal,
      });
    } finally {
      req.removeListener("aborted", onPrepareAbort);
      res.removeListener("close", onPrepareAbort);
    }
    if (prepared.status === 204) { // matching already-accepted repetition
      res.writeHead(204, { "cache-control": "no-store" });
      res.end();
      return;
    }
    // Failed attachment/precommit disconnect retires the continuation
    // capability and aborts the existing run through its normal path.
    await attachAndStart(req, res, prepared);
  };
  const OWNED = new Set(["/v1/chat/completions", "/chat/completions", "/v1/stream", "/v1/streams/lookup", "/_runtime/turns/cancel", "/_runtime/turns/preflight-status", "/_runtime/browser/pi-correlation/receipt"]);
  const handle = async (req, res, url) => {
    if (!OWNED.has(url.pathname)) return false;
    const method = req.method;
    const allowed = url.pathname === "/v1/stream" ? ["GET", "DELETE"] : ["POST"];
    if (!allowed.includes(method)) {
      jsonReply(res, 405, { error: { code: "MIRA_CONVERSATION_METHOD", message: "MIRA_CONVERSATION_METHOD" } });
      return true;
    }
    try {
      assertIncarnation();
      guard(req, url); // existing actual-listening-port Host/Origin/application-control check
      if (method === "POST" && url.search) throw fail("MIRA_CONVERSATION_QUERY_INVALID", 400); // all POST routes: no query
      if (url.pathname === "/v1/chat/completions" || url.pathname === "/chat/completions") {
        const body = await decodeJsonBody(req, MAX_COMPLETION_BYTES);
        // Token-qualified live tool continuation before new-submission classification.
        if (singleHeader(req, "x-turn-token") !== null) await handleContinuation(req, res, body);
        else await handleFresh(req, res, body);
      } else if (url.pathname === "/v1/stream") {
        if (method === "GET") {
          // R04-O: a nonempty GET body rejects before the continuity lookup.
          const body = await readBody(req, MAX_SMALL_BODY_BYTES);
          if (body.length > 0) throw fail("MIRA_STREAM_INPUT_INVALID", 400);
          // C-R6 resume: exact query/header validation, describe and attach; no
          // submission/model lookup. The frozen browser-conversation hint is ignored.
          const { convId, from } = streamQuery(url, true);
          const described = continuity.describe(convId);
          if (!described) throw fail("MIRA_STREAM_UNKNOWN", 404);
          narrowStream(req, described);
          attachOrThrow(continuity, described, from, req, res);
        } else {
          const body = await readBody(req, MAX_SMALL_BODY_BYTES);
          if (body.length > 0) throw fail("MIRA_STREAM_INPUT_INVALID", 400);
          const { convId } = streamQuery(url, false);
          const described = continuity.describe(convId);
          if (described) narrowStream(req, described);
          if (described) {
            try { await continuity.cancel(described, "stream-cancelled"); }
            catch { throw fail("MIRA_CONVERSATION_FAILED", 500); } // safe 500; the owner stays fenced
          }
          res.writeHead(204, { "cache-control": "no-store" });
          res.end(); // 204 after settlement; absent record 204
        }
      } else if (url.pathname === "/v1/streams/lookup") {
        const body = await decodeJsonBody(req, MAX_SMALL_BODY_BYTES, ["conversation_ids"]);
        const ids = body.conversation_ids;
        if (!Array.isArray(ids) || ids.length > MAX_LOOKUP_IDS || ids.some((id) => !bounded(id, MAX_WIRE_ID_BYTES)))
          throw fail("MIRA_STREAM_LOOKUP_INVALID", 400);
        jsonReply(res, 200, continuity.lookup(ids));
      } else if (url.pathname === "/_runtime/turns/cancel") {
        const wireId = singleHeader(req, "x-conversation-id");
        const turnToken = singleHeader(req, "x-turn-token");
        if (!bounded(wireId, MAX_WIRE_ID_BYTES) || !bounded(turnToken)) throw fail("MIRA_CONVERSATION_IDENTITY_INVALID", 400);
        const body = await decodeJsonBody(req, MAX_SMALL_BODY_BYTES, ["reason"]);
        if (!bounded(body.reason)) throw fail("MIRA_TURN_CANCEL_INVALID", 400);
        await conversation.cancel({ wireId, turnToken, reason: body.reason });
        res.writeHead(204, { "cache-control": "no-store" });
        res.end();
      } else if (url.pathname === "/_runtime/turns/preflight-status") {
        const body = await decodeJsonBody(req, MAX_SMALL_BODY_BYTES, ["browser_conversation_id", "conversation_id"]);
        if (!bounded(body.conversation_id, MAX_WIRE_ID_BYTES) || !bounded(body.browser_conversation_id))
          throw fail("MIRA_CONVERSATION_IDENTITY_INVALID", 400);
        jsonReply(res, 200, { compacting: conversation.isCompacting({ wireId: body.conversation_id, conversationId: body.browser_conversation_id }) });
      } else {
        const body = await decodeJsonBody(req, MAX_SMALL_BODY_BYTES, RECEIPT_FIELDS);
        if (body.version !== 1) throw fail("MIRA_RECEIPT_INVALID", 400);
        const receipt = await conversation.acknowledge(body);
        if (receipt?.summary && req.headers.accept === "application/vnd.haccu.checkpoint+json") {
          res.writeHead(200,{"cache-control":"no-store","content-type":"application/json"});
          res.end(JSON.stringify({summary:receipt.summary}));
          return true;
        }
        res.writeHead(204, { "cache-control": "no-store" });
        res.end();
      }
    } catch (error) {
      safeError(res, error);
    }
    return true;
  };
  return Object.freeze({ handle });
}
