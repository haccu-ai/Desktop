// C-R14/T10 — tool HTTP shim (S-UI-HOST boundary). Owns the four tool routes:
// claim minting, the private llama /tools ingress, native tool discovery and
// the vendor-owned managed MCP Streamable HTTP transport. Decoding and safe
// error projection stay here; claims, effects, receipts and tool definitions
// stay with the conversation-product owner through the closed http handle.
const MAX_WIRE_ID_BYTES = 8706;
const MAX_ID_BYTES = 512;
const MAX_TOOL_BODY_BYTES = 32 * 1024 * 1024; // T02 request/result JSON envelope
const MAX_JSON_DEPTH = 64;
const SAFE_STATUS = new Set([400, 403, 404, 405, 409, 413, 415, 429, 500, 503]);
const fail = (code, status) => Object.assign(new Error(code), { code, status });
const utf8Bytes = (value) => Buffer.byteLength(value, "utf8");
const bounded = (value, limit = MAX_ID_BYTES) => typeof value === "string" && value.length > 0 && utf8Bytes(value) <= limit;
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
function boundedJson(text, limit) {
  if (utf8Bytes(text) > limit) throw fail("MIRA_TOOL_TOO_LARGE", 413);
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
    else if (ch === "{" || ch === "[") { if (++depth > MAX_JSON_DEPTH) throw fail("MIRA_TOOL_INPUT_INVALID", 400); }
    else if (ch === "}" || ch === "]") depth -= 1;
  }
  if (inString || escaped || depth !== 0) throw fail("MIRA_TOOL_INPUT_INVALID", 400);
  try { return JSON.parse(text); } catch { throw fail("MIRA_TOOL_INPUT_INVALID", 400); }
}
async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw fail("MIRA_TOOL_TOO_LARGE", 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function decodeJsonBody(req, limit, closedKeys) {
  if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw fail("MIRA_TOOL_MEDIA_TYPE", 415);
  const bytes = await readBody(req, limit);
  const value = boundedJson(bytes.toString("utf8"), limit);
  if (!plain(value)) throw fail("MIRA_TOOL_INPUT_INVALID", 400);
  if (closedKeys && Object.keys(value).sort().join(",") !== [...closedKeys].sort().join(",")) throw fail("MIRA_TOOL_INPUT_INVALID", 400);
  return value;
}
// Duplicate identity headers are rejected, never folded (Node returns arrays).
function singleHeader(req, name) {
  const value = req.headers[name];
  if (Array.isArray(value)) throw fail("MIRA_TOOL_IDENTITY_INVALID", 400);
  return typeof value === "string" && value.length > 0 ? value : null;
}
function recoveryRequest(req, res) {
  if (req.headers["x-mira-tool-recovery"] === undefined) return false;
  if (singleHeader(req, "x-mira-tool-recovery") !== "1" || req.aborted || res.destroyed) throw fail("MIRA_TOOL_EFFECT_HEADERS", 400);
  return true;
}
function notDispatched(res) {
  res.setHeader("x-mira-recovery-status", "not-dispatched");
  return "MIRA_TOOL_RECOVERY_NOT_DISPATCHED";
}
function jsonReply(res, status, value) {
  if (res.writableEnded) return;
  const bytes = Buffer.from(JSON.stringify(value));
  if (!res.headersSent) res.writeHead(status, {
    "content-type": "application/json",
    "content-length": String(bytes.length),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(bytes);
}
// Bounded safe error projection: code/message only, no raw stack, key, path
// or tool body; the fixed 500 projection for internal unexpected failure.
function safeError(res, error) {
  const status = SAFE_STATUS.has(error?.status) ? error.status : 500;
  const code = status === 500 || typeof error?.code !== "string" ? "MIRA_CONVERSATION_FAILED" : error.code;
  jsonReply(res, status, { error: { code, message: status === 500 ? "The conversation could not be completed." : code } });
}
function projectSearchVerification(res, name, result) {
  if (name !== "web_search_web" || res.headersSent) return;
  const text = typeof result?.error === "string" ? result.error : result?.isError === true
    ? result.content?.filter(part => part.type === "text").map(part => part.text).join("\n") : "";
  const match = /MIRA_WEB_SEARCH_BLOCKED \[([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\]:/.exec(text || "");
  if (match) res.setHeader("x-mira-search-verification", match[1]);
}
// Request-abort signal scoped to one effect/dispatch request.
const requestSignal = (req, res) => {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  req.once("aborted", onAbort);
  res.once("close", onAbort);
  return { signal: controller.signal, release: () => { req.removeListener("aborted", onAbort); res.removeListener("close", onAbort); } };
};

// Only a live, explicitly subscribed coding invocation streams. Keep MCP's
// normal JSON response for all other clients, including receipt recovery.
function progressSink(extra,progressToken,res) {
  const streams={stdout:new TextDecoder(),stderr:new TextDecoder()};
  const tails=new Map();
  let sent=0,next=0,pending=false,timer,closed=false;
  const stop=()=>{closed=true;clearTimeout(timer);tails.clear()};
  const done=()=>closed || extra.signal.aborted || res.destroyed || res.writableEnded || sent>=128;
  const flush=()=>{
    if(done() || pending || timer || !tails.size)return;
    const delay=next-performance.now();
    if(delay>0){
      timer=setTimeout(()=>{timer=undefined;flush()},Math.ceil(delay));
      return;
    }
    const [stream,text]=tails.entries().next().value;
    tails.delete(stream);
    next=performance.now()+250;
    pending=true;
    const message=JSON.stringify({stream,text:Array.from(text).slice(-1024).join("")});
    // The SDK sends on this one request. Never hold up process I/O or cleanup.
    void (async()=>{
      try{await extra.sendNotification({method:"notifications/progress",params:{progressToken,progress:++sent,message}})}
      catch{stop()}
      finally{pending=false;flush()}
    })();
  };
  return {stop,onOutput(stream,bytes){
    if(done())return;
    const text=streams[stream].decode(bytes,{stream:true});
    if(!text)return;
    tails.set(stream,((tails.get(stream)??"")+text).slice(-2048));
    flush();
  }};
}

export function createToolHttp({ connections, conversation, mcpSdk, assertIncarnation, retirementSignal, guard }) {
  if (!conversation || !mcpSdk
    || typeof assertIncarnation !== "function" || typeof guard !== "function"
    || !(retirementSignal instanceof AbortSignal)
    || !["validateFresh", "discardFresh", "submit", "prepareContinuation", "readToolInventory", "listManagedTools", "listNativeTools", "claim", "executeLlama", "executeManaged", "cancel", "acknowledge"]
      .every((name) => typeof conversation[name] === "function")
    || typeof mcpSdk.Server !== "function" || typeof mcpSdk.StreamableHTTPServerTransport !== "function"
    || !mcpSdk.ListToolsRequestSchema || !mcpSdk.CallToolRequestSchema) {
    throw new TypeError("MIRA_TOOL_HTTP_DEPENDENCY_INVALID");
  }
  // T10/R04-N: per-request close settlements tracked in the shim's pending
  // set; any close rejection is retained as the first cleanup debt.
  const pending = new Set();
  let cleanupDebt = null;
  const rememberDebt = (error) => { if (!cleanupDebt) cleanupDebt = error; };
  const track = (promise) => {
    const entry = Promise.resolve(promise);
    pending.add(entry);
    entry.catch((error) => rememberDebt(error)).finally(() => pending.delete(entry));
  };
  const handleClaims = async (req, res) => {
    const wireId = singleHeader(req, "x-conversation-id");
    const turnToken = singleHeader(req, "x-turn-token");
    if (!bounded(wireId, MAX_WIRE_ID_BYTES) || !bounded(turnToken)) throw fail("MIRA_TOOL_CLAIM_HEADERS", 400);
    const body = await decodeJsonBody(req, MAX_TOOL_BODY_BYTES, ["arguments", "name"]);
    if (typeof body.name !== "string" || !body.name || !plain(body.arguments)) throw fail("MIRA_TOOL_CLAIM_BODY", 400);
    const result = conversation.claim({ wireId, turnToken, name: body.name, arguments: body.arguments });
    jsonReply(res, 200, { claim: result.claim }); // only the random claim token
  };
  const handleNativeTools = async (req, res) => {
    // R04-O: a nonempty GET body rejects before any inventory read.
    const body = await readBody(req, MAX_TOOL_BODY_BYTES);
    if (body.length > 0) throw fail("MIRA_TOOL_INPUT_INVALID", 400);
    const abort = requestSignal(req, res);
    try {
      // Exact T13 filtered vendor rows; never private definitions.
      jsonReply(res, 200, await conversation.listNativeTools(abort.signal));
    } finally {
      abort.release();
    }
  };
  const handleLlamaTools = async (req, res) => {
    const wireId = singleHeader(req, "x-conversation-id");
    const turnToken = singleHeader(req, "x-turn-token");
    const claim = singleHeader(req, "x-invocation-claim");
    if (!bounded(wireId, MAX_WIRE_ID_BYTES) || !bounded(turnToken) || !claim) throw fail("MIRA_TOOL_EFFECT_HEADERS", 400);
    const body = await decodeJsonBody(req, MAX_TOOL_BODY_BYTES, ["params", "tool"]);
    if (typeof body.tool !== "string" || !body.tool || !plain(body.params)) throw fail("MIRA_TOOL_EFFECT_BODY", 400);
    const abort = requestSignal(req, res);
    try {
      // Stock public result projection: the owner's response object verbatim.
      const result = await conversation.executeLlama({ wireId, turnToken, claim, tool: body.tool, params: body.params, signal: abort.signal, recovery: recoveryRequest(req, res),
        onSearchVerification: (id) => {
          if (body.tool !== "web_search_web" || res.headersSent || abort.signal.aborted) return;
          res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff", "x-mira-search-verification": id });
          res.flushHeaders(); // The browser shows consent while this same effect remains pending.
        } });
      if (result.notDispatched) return jsonReply(res, 200, { error: notDispatched(res) });
      projectSearchVerification(res, body.tool, result.response);
      jsonReply(res, 200, result.response);
    } finally {
      abort.release();
    }
  };
  const handleMcp = async (req, res, link) => {
    if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw fail("MIRA_TOOL_MEDIA_TYPE", 415);
    const bytes = await readBody(req, MAX_TOOL_BODY_BYTES);
    let body;
    if (bytes.length > 0) body = boundedJson(bytes.toString("utf8"), MAX_TOOL_BODY_BYTES);
    if (recoveryRequest(req, res) && (!plain(body) || body.method !== "tools/call" || body.id == null)) throw fail("MIRA_TOOL_INPUT_INVALID", 400);
    // One vendor server + transport per guarded request (T10 stateless).
    const server = new mcpSdk.Server({ name: "mira-managed-tools", version: "1.0.0" }, { capabilities: { tools: {} } });
    const token=body?.params?._meta?.progressToken;
    const streaming=!link && body?.method==="tools/call" && body.id!=null &&
      body.params?.name==="seam_command" && (bounded(token)||Number.isSafeInteger(token)) && !recoveryRequest(req,res);
    const transport = new mcpSdk.StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: !streaming });
    server.setRequestHandler(mcpSdk.ListToolsRequestSchema, async (request, extra) => {
      // No cursor/pagination is advertised; reject rather than truncate.
      if (request.params?.cursor !== undefined) throw new Error("MIRA_TOOL_MCP_CURSOR");
      const definitions = link ? await connections.discover(link,extra.signal) : await conversation.listManagedTools(extra.signal);
      return { tools: definitions.map(({ name, title, description, parameters }) => ({ name, title, description, inputSchema: parameters })) };
    });
    server.setRequestHandler(mcpSdk.CallToolRequestSchema, async (request, extra) => {
      const wireId = singleHeader(req, "x-conversation-id");
      const turnToken = singleHeader(req, "x-turn-token");
      if (!bounded(wireId, MAX_WIRE_ID_BYTES) || !bounded(turnToken)) throw new Error("MIRA_TOOL_MCP_RUN_HEADERS");
      const params = request.params;
      if (!plain(params) || typeof params.name !== "string" || !params.name || !plain(params.arguments)) throw new Error("MIRA_TOOL_MCP_PARAMS");
      if (link ? !params.name.startsWith("mcp__"+link+"__") : connections?.reserved(params.name))
        throw new Error("MIRA_TOOL_MCP_PARAMS");
      // The claim is transport bookkeeping: captured, then removed before the
      // T03 canonical arguments digest (arguments are params.arguments only).
      const claim = params._meta && typeof params._meta.invocationClaim === "string" && params._meta.invocationClaim ? params._meta.invocationClaim : null;
      if (!claim) throw new Error("MIRA_TOOL_MCP_CLAIM");
      const progress=streaming?progressSink(extra,token,res):null;
      let result;
      try {
        result=await conversation.executeManaged({wireId,turnToken,claim,name:params.name,arguments:params.arguments,
          threadHeaders:params._meta?.threadHeaders,signal:extra.signal,recovery:recoveryRequest(req,res),
          ...(progress?{onOutput:progress.onOutput}:{})});
      } finally { progress?.stop(); }
      if (result.notDispatched) return { content: [{ type: "text", text: notDispatched(res) }], isError: true };
      // Owner's CallToolResult content/isError/structuredContent preserved.
      return result.callToolResult;
    });
    let closed = false;
    const cleanup = () => {
      if (closed) return Promise.resolve();
      closed = true;
      return Promise.allSettled([
        Promise.resolve(transport.close?.()),
        Promise.resolve(server.close?.()),
      ]).then((results) => { for (const result of results) if (result.status === "rejected") rememberDebt(result.reason); return undefined; });
    };
    // Finish/close cleanup attaches before connect/handleRequest so even an
    // immediately completed notification is cleaned up.
    res.once("finish", () => track(cleanup()));
    res.once("close", () => track(cleanup()));
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (error) {
      // Safe HTTP fallback only if headers are unwritten; same cleanup after.
      if (!res.headersSent) safeError(res, error);
    } finally {
      track(cleanup());
    }
  };
  const OWNED = new Set(["/_runtime/web-tool-permission", "/_runtime/tool-claims", "/tools", "/_runtime/mcp"]);
  // R04-N: retirement fences new owned routes; quiesce joins the cleanups.
  let retired = false;
  const beginRetire = () => { retired = true; };
  const quiesce = async () => {
    if (retirementSignal.aborted && !retired) beginRetire();
    while (pending.size) await Promise.allSettled([...pending]);
    if (cleanupDebt) throw cleanupDebt;
  };
  const handle = async (req, res, url) => {
    const link=/^\/_runtime\/mcp\/(p[a-f0-9]{16})$/.exec(url.pathname)?.[1];
    if (!link && !OWNED.has(url.pathname)) return false;
    if (retired) { jsonReply(res, 503, { error: { code: "MIRA_TOOL_RETIRED", message: "MIRA_TOOL_RETIRED" } }); return true; }
    const method = req.method;
    const allowed = url.pathname === "/tools" ? ["GET", "POST"] : ["POST"];
    if (!allowed.includes(method)) {
      jsonReply(res, 405, { error: { code: "MIRA_TOOL_METHOD", message: "MIRA_TOOL_METHOD" } });
      return true;
    }
    try {
      assertIncarnation();
      guard(req, url); // existing actual-listening-port Host/Origin/application-control check
      if (url.search) throw fail("MIRA_TOOL_QUERY_INVALID", 400); // GET/POST: no query
      if (url.pathname === "/_runtime/web-tool-permission") {
        const wireId = singleHeader(req, "x-conversation-id");
        const turnToken = singleHeader(req, "x-turn-token");
        const { callId, waiting } = await decodeJsonBody(req, 4096, ["callId", "waiting"]);
        if (!bounded(wireId, MAX_WIRE_ID_BYTES) || !bounded(turnToken) || !bounded(callId) || typeof waiting !== "boolean") {
          throw fail("MIRA_WEB_PERMISSION_INVALID", 400);
        }
        conversation.setWebPermission({ wireId, turnToken, callId, waiting });
        jsonReply(res, 200, { waiting });
      } else if (url.pathname === "/_runtime/tool-claims") await handleClaims(req, res);
      else if (url.pathname === "/tools") {
        if (method === "GET") await handleNativeTools(req, res);
        else await handleLlamaTools(req, res);
      } else {
        if(link && !connections?.owns(link))throw fail("MIRA_TOOL_INPUT_INVALID",400);
        await handleMcp(req, res, link);
      }
    } catch (error) {
      safeError(res, error);
    }
    return true;
  };
  return Object.freeze({ handle, beginRetire, quiesce });
}
