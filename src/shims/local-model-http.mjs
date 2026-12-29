const planningAccept = value => /(?:^|,)\s*application\/x-mira-local-planning-v1\+ndjson\s*(?:;|,|$)/i.test(value || "");
const planningId = value => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
const planningBody = async (req) => { let bytes = ""; for await (const chunk of req) { bytes += chunk; if (Buffer.byteLength(bytes) > 65536) throw new Error("REQUEST_TOO_LARGE"); } return JSON.parse(bytes); };
const stalePlanning = () => ({ error: { code: "PHASE3_CYCLE_A_ACTION_STALE", message: "Model choice expired" } });

const abortScope = (req, res) => {
  const controller = new AbortController(); let pending = true;
  const requestSocket = req.socket;
  const abort = () => { if (pending) controller.abort(); };
  req.once("aborted", abort); requestSocket.once("close", abort); res.once("close", abort);
  return {
    controller,
    settle: () => { pending = false; },
    release: () => { pending = false; req.off("aborted", abort); requestSocket.off("close", abort); res.off("close", abort); },
  };
};

const streamPlanning = async (res, send, run, controller) => {
  let startedAt = 0, operationId, started = false, blocked = false, ended = false, sentBytes = 0, pendingProgress, pendingFinal;
  const stop = () => { res.off("drain", drain); };
  const write = (frame) => { const raw = `${JSON.stringify(frame)}\n`; const size = Buffer.byteLength(raw); if (size > 65536 || sentBytes + size > 1048576) { ended = true; controller.abort(new Error("MIRA_PLANNING_FRAME_INVALID")); res.destroy(); stop(); return false; } sentBytes += size; if (!res.write(raw)) blocked = true; return !blocked; };
  const flush = () => { if (ended || blocked) return; if (pendingProgress) { const frame = pendingProgress; pendingProgress = undefined; if (!write(frame)) return; } if (pendingFinal) { const frame = pendingFinal; pendingFinal = undefined; write(frame); ended = true; res.end(); stop(); } };
  const drain = () => { blocked = false; flush(); };
  const onStart = (frame) => { if (started || ended) return; started = true; operationId = frame.operationId; startedAt = performance.now(); res.writeHead(200, { "cache-control": "no-store", "x-content-type-options": "nosniff", "content-type": "application/x-mira-local-planning-v1+ndjson" }); write(frame); };
  const onProgress = (frame) => { if (ended) return; const value = { ...frame, elapsedMs: Math.floor(performance.now() - startedAt) }; if (blocked) pendingProgress = value; else write(value); };
  res.on("drain", drain);
  let result;
  try { result = await run({ onStart, onProgress }); }
  catch (error) {
    if (!started) { ended = true; stop(); return send(res, 500, JSON.stringify({ error: { code: "LOCAL_MODEL_CONTEXT_UNAVAILABLE", message: "Model Unavailable" } }), { "content-type": "application/json", "cache-control": "no-store" }); }
    ended = true; controller.abort(error); res.destroy(); stop(); return;
  }
  if (controller.signal.aborted || res.destroyed || res.writableEnded || ended) { stop(); return; }
  if (!started) { ended = true; stop(); return send(res, result.status, JSON.stringify(result.body), { "content-type": "application/json", "cache-control": "no-store" }); }
  pendingFinal = { v: 1, type: "final", operationId, status: result.status, body: result.body }; flush();
};

export const createLocalModelHttp = ({ host, guard, send }) => {
  const hasLiveReply = () => host.composition?.continuity?.hasLiveReply?.() === true;
  const modelTargets = async (req, res) => {
    const fallback = host.local?.selection?.modelTargets() ?? {modelTargets:{items:[],draftDefaultIdentity:null},model:{state:"unconfigured"}};
    try { return send(res, 200, JSON.stringify(await host.composition.services.conversationProduct.modelTargets()), {"content-type":"application/json"}); } catch { return send(res, 200, JSON.stringify(fallback), {"content-type":"application/json"}); } // R01-E — canonical conversation-product target catalogue; the local fallback serves only a genuine catalogue-service failure.
  };

  const chooseLibrary = async (req, res) => {
    if (req.headers.origin !== `http://127.0.0.1:${host.port}` || req.headers.host !== `127.0.0.1:${host.port}`) return send(res,403,"Forbidden");
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    try {
      return send(res,200,JSON.stringify(await host.local.library.choose(controller.signal)),{"content-type":"application/json"});
    } catch (error) {
      if (controller.signal.aborted) return;
      const busy = error.message === "LOCAL_MODEL_TRANSACTION_BUSY";
      return send(res,busy ? 409 : 400,JSON.stringify({error:{code:"MODEL_LIBRARY_UNAVAILABLE",message:busy ? "The model is busy. Try again when it is idle." : "Could not open this models folder. Check that it is available and try again."}}),{"content-type":"application/json"});
    }
  };

  const registerFile = async (req, res) => {
    if (req.headers.origin !== `http://127.0.0.1:${host.port}` || req.headers.host !== `127.0.0.1:${host.port}`) return send(res,403,"Forbidden");
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    try {
      return send(res,200,JSON.stringify(await host.local.library.registerFile(host.local.selection.rememberedModels,controller.signal)),{"content-type":"application/json","cache-control":"no-store"});
    } catch (error) {
      if (controller.signal.aborted) return;
      const known = {
        LOCAL_MODEL_FILE_MISSING:[400,"That model file could not be found. Choose it again."],
        LOCAL_MODEL_FILE_NOT_GGUF:[400,"Choose a GGUF model file."],
        LOCAL_MODEL_PICKER_BUSY:[409,"A file chooser is already open."]
      }[error.code];
      const [status,message] = known ?? [500,"Could not add this model. Try again."];
      return send(res,status,JSON.stringify({error:{code:known ? error.code : "MODEL_REGISTRATION_FAILED",message}}),{"content-type":"application/json"});
    }
  };

  const remembered = async (req, res) => {
    guard(req);
    return send(res,200,JSON.stringify(await host.local.library.list(await host.local.selection.rememberedModels.list({includeFile:true}))),{"content-type":"application/json","cache-control":"no-store"});
  };

  const disconnect = async (req, res) => {
    if (req.headers.origin !== `http://127.0.0.1:${host.port}` || req.headers.host !== `127.0.0.1:${host.port}`) return send(res,403,"Forbidden");
    try {
      if (!host.local?.selection) throw new Error("LOCAL_MODEL_TRANSACTION_BUSY");
      await host.local.selection.disconnect(req.headers["x-mira-model-identity"]);
      return send(res,200,"{}",{"content-type":"application/json"});
    } catch (error) {
      const busy = error.message === "LOCAL_MODEL_TRANSACTION_BUSY";
      return send(res,busy ? 409 : 500,JSON.stringify({error:{code:"MIRA_MODEL_DISCONNECT_FAILED",message:busy ? "The model is busy or has changed. Try again when it is idle." : "HACCU Desktop could not release the model. Restart HACCU Desktop before trying again."}}),{"content-type":"application/json"});
    }
  };

  // Returns false when the request was aborted before a reply, so dispatch continues exactly as it did inline.
  const select = async (req, res) => {
    const scope = abortScope(req, res); const { controller } = scope;
    const reject = (status, code) => send(res, status, JSON.stringify({error:{code,message:"Model Unavailable"}}), {"content-type":"application/json"});
    try {
      if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) return reject(400, "PHASE3_CYCLE_B_SELECTION_INVALID");
      const chunks = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > 65536) return reject(413, "PHASE3_CYCLE_B_REQUEST_TOO_LARGE"); chunks.push(chunk); }
      let body; try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return reject(400, "PHASE3_CYCLE_B_SELECTION_INVALID"); }
      // R01-E — the already-selected local-runtime admission route only;
      // a hosted body has no state-changing semantics here (the browser
      // model-selector owner is the hosted selection state).
      if (!body || typeof body.file !== "string" || typeof body.profile !== "string" || Object.keys(body).sort().join(",") !== "file,profile") return reject(400, "PHASE3_CYCLE_B_SELECTION_INVALID");
      if (!host.local?.selection) return reject(409, "PHASE3_CYCLE_B_SELECTION_STALE");
      const result = await host.local.selection.admitSelection(body, { lease: req.headers["x-mira-selection-lease"], incarnationId: req.headers["x-mira-incarnation"], uiRevision: req.headers["x-mira-ui-revision"], signal: controller.signal });
      if (controller.signal.aborted || res.destroyed || res.writableEnded) return;
      scope.settle();
      return send(res, result.status, JSON.stringify(result.body), {"content-type":"application/json"});
    } catch (error) {
      if (!controller.signal.aborted && !res.destroyed && !res.writableEnded) return reject(500, "PHASE3_CYCLE_B_SELECTION_FAILED");
    } finally {
      scope.release();
    }
    return false;
  };

  const browse = async (req, res) => {
    const scope = abortScope(req, res); const { controller } = scope;
    try {
      const optedIn = planningAccept(req.headers.accept);
      const validPlanningRequest = () => {
        const status = host.status(); const hostHeader = req.headers.host;
        const origin = req.headers.origin;
        if (hostHeader !== `127.0.0.1:${host.port}` || origin !== `http://127.0.0.1:${host.port}`) return 403;
        return req.headers["x-mira-incarnation"] === host.incarnationId && req.headers["x-mira-ui-revision"] === host.revision && host.incarnationId === status.incarnationId ? 200 : 409;
      };
      if (optedIn && validPlanningRequest() !== 200) return send(res, validPlanningRequest(), JSON.stringify(validPlanningRequest() === 403 ? { error: { code: "MIRA_ORIGIN_INVALID", message: "Model Unavailable" } } : stalePlanning()), { "content-type": "application/json" });
      if (optedIn) { let bodyBytes = 0; for await (const chunk of req) { bodyBytes += chunk.length; if (bodyBytes > 65536) break; } if (bodyBytes !== 0 || req.headers["content-type"] !== undefined) return send(res, bodyBytes > 65536 ? 413 : 400, JSON.stringify({ error: { code: "PHASE3_CYCLE_A_GPU_SELECTION_INVALID", message: "Invalid graphics-card selection" } }), { "content-type": "application/json" }); }
      if (optedIn) return await streamPlanning(res, send, (options) => host.local.cycleA.beginBrowse({ hasLiveReply, signal: controller.signal, reviewGpu:req.headers["x-mira-gpu-review"]==="1", settingsOnly:req.headers["x-mira-gpu-settings"] === "1", rememberedId:req.headers["x-mira-remembered-model"], ...options }), controller);
      const result = await host.local.cycleA.beginBrowse({ hasLiveReply, signal: controller.signal });
      if (controller.signal.aborted || res.destroyed || res.writableEnded) return;
      return send(res, result.status, JSON.stringify(result.body), { "content-type": "application/json" });
    } finally {
      scope.release();
    }
  };

  const browseGpu = async (req, res) => {
    const scope = abortScope(req, res); const { controller } = scope;
    try {
      let bytes=""; for await(const chunk of req){ if (controller.signal.aborted) return; bytes+=chunk; if(Buffer.byteLength(bytes)>65536) return send(res,413,JSON.stringify({error:{code:"PHASE3_CYCLE_A_REQUEST_TOO_LARGE",message:"Request too large"}}),{"content-type":"application/json"}); }
      let body; try { body=JSON.parse(bytes); } catch { return send(res,400,JSON.stringify({error:{code:"PHASE3_CYCLE_A_GPU_SELECTION_INVALID",message:"Invalid graphics-card selection"}}),{"content-type":"application/json"}); }
      if(!/^application\/json(?:;|$)/i.test(req.headers["content-type"]||"") || !body || typeof body !== "object" || Array.isArray(body)) return send(res,400,JSON.stringify({error:{code:"PHASE3_CYCLE_A_GPU_SELECTION_INVALID",message:"Invalid graphics-card selection"}}),{"content-type":"application/json"});
      const optedIn = planningAccept(req.headers.accept);
      const planningStatus = () => {
        const status = host.status();
        if (req.headers.host !== `127.0.0.1:${host.port}` || req.headers.origin !== `http://127.0.0.1:${host.port}`) return 403;
        if (req.headers["x-mira-incarnation"] !== host.incarnationId || req.headers["x-mira-ui-revision"] !== host.revision || host.incarnationId !== status.incarnationId || body.incarnationId !== host.incarnationId || body.uiRevision !== host.revision) return 409;
        return 200;
      };
      if (optedIn && planningStatus() !== 200) return send(res, planningStatus(), JSON.stringify(planningStatus() === 403 ? { error: { code: "MIRA_ORIGIN_INVALID", message: "Model Unavailable" } } : stalePlanning()), { "content-type": "application/json" });
      if (optedIn) return await streamPlanning(res, send, (options) => host.local.cycleA.continueGpuChoice(body, { hasLiveReply, signal: controller.signal, rememberedId:req.headers["x-mira-remembered-model"], ...options }), controller);
      const result = await host.local.cycleA.continueGpuChoice(body, { hasLiveReply, signal: controller.signal });
      if (controller.signal.aborted || res.destroyed || res.writableEnded) return;
      return send(res,result.status,JSON.stringify(result.body),{"content-type":"application/json"});
    } finally {
      scope.release();
    }
  };

  const cancelPlanning = async (req, res) => {
    try {
      if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) return send(res, 400, JSON.stringify({ error: { code: "PHASE3_CYCLE_A_GPU_SELECTION_INVALID", message: "Invalid graphics-card selection" } }), { "content-type": "application/json" });
      const body = await planningBody(req);
      if (!body || Object.keys(body).sort().join(",") !== "incarnationId,operationId,uiRevision" || !planningId(body.operationId)) return send(res, 400, JSON.stringify({ error: { code: "PHASE3_CYCLE_A_GPU_SELECTION_INVALID", message: "Invalid graphics-card selection" } }), { "content-type": "application/json" });
      if (req.headers.host !== `127.0.0.1:${host.port}` || req.headers.origin !== `http://127.0.0.1:${host.port}`) return send(res, 403, JSON.stringify({ error: { code: "MIRA_ORIGIN_INVALID", message: "Model Unavailable" } }), { "content-type": "application/json" });
      if (req.headers["x-mira-incarnation"] !== host.incarnationId || req.headers["x-mira-ui-revision"] !== host.revision || body.incarnationId !== host.incarnationId || body.uiRevision !== host.revision || host.status()?.incarnationId !== host.incarnationId) return send(res, 409, JSON.stringify(stalePlanning()), { "content-type": "application/json" });
      const result = await host.local.cycleA.cancelPlanning(body);
      return send(res, result.status, JSON.stringify(result.body), { "content-type": "application/json" });
    } catch (error) {
      return send(res, error?.message === "REQUEST_TOO_LARGE" ? 413 : 400, JSON.stringify({ error: { code: "PHASE3_CYCLE_A_GPU_SELECTION_INVALID", message: "Invalid graphics-card selection" } }), { "content-type": "application/json" });
    }
  };

  // F00-G2/G3 — the incarnation's GPU startup decision surface. A GET
  // observes (and, when needed, opens) the pending decision without
  // requesting a model or modifying the GPU preference; the typed
  // continue/cancel POST commits it. Both bind the exact same-origin/
  // host and the caller's incarnation/revision.
  const gpuStartup = async (req, res) => {
    const scope = abortScope(req, res); const { controller } = scope;
    try {
      if (req.headers.host !== `127.0.0.1:${host.port}` || (req.headers.origin !== undefined && req.headers.origin !== `http://127.0.0.1:${host.port}`)) return send(res, 403, JSON.stringify({ error: { code: "MIRA_ORIGIN_INVALID", message: "Model Unavailable" } }), { "content-type": "application/json" });
      let bodyBytes = 0; for await (const chunk of req) { bodyBytes += chunk.length; if (bodyBytes > 65536) break; } if (bodyBytes !== 0) return send(res, 400, JSON.stringify({ error: { code: "PHASE3_CYCLE_A_GPU_SELECTION_INVALID", message: "Invalid graphics-card selection" } }), { "content-type": "application/json" });
      const result = await host.local.cycleA.startupDecision({ signal: controller.signal, countOnly:req.headers["x-mira-gpu-settings"] === "1" });
      if (controller.signal.aborted || res.destroyed || res.writableEnded) return;
      return send(res, result.status, JSON.stringify(result.body), { "content-type": "application/json", "cache-control": "no-store" });
    } finally { scope.release(); }
  };

  const gpuStartupContinue = async (req, res) => {
    const scope = abortScope(req, res); const { controller } = scope;
    try {
      let bytes = ""; for await (const chunk of req) { if (controller.signal.aborted) return; bytes += chunk; if (Buffer.byteLength(bytes) > 65536) return send(res, 413, JSON.stringify({ error: { code: "PHASE3_CYCLE_A_REQUEST_TOO_LARGE", message: "Request too large" } }), { "content-type": "application/json" }); }
      let body; try { body = JSON.parse(bytes); } catch { return send(res, 400, JSON.stringify({ error: { code: "PHASE3_CYCLE_A_GPU_SELECTION_INVALID", message: "Invalid graphics-card selection" } }), { "content-type": "application/json" }); }
      const status = host.status();
      const planningStatus = () => {
        // Same-origin authority: the host header must bind and a present
        // origin must match; the incarnation/revision binding below is
        // the typed freshness boundary (matching the plain browse path).
        if (req.headers.host !== `127.0.0.1:${host.port}` || (req.headers.origin !== undefined && req.headers.origin !== `http://127.0.0.1:${host.port}`)) return 403;
        if (req.headers["x-mira-incarnation"] !== host.incarnationId || req.headers["x-mira-ui-revision"] !== host.revision || host.incarnationId !== status.incarnationId || body?.incarnationId !== host.incarnationId || body?.uiRevision !== host.revision) return 409;
        return 200;
      };
      if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "") || !body || typeof body !== "object" || Array.isArray(body) || planningStatus() !== 200) return send(res, planningStatus() === 403 ? 403 : planningStatus() === 409 ? 409 : 400, JSON.stringify(planningStatus() === 403 ? { error: { code: "MIRA_ORIGIN_INVALID", message: "Model Unavailable" } } : planningStatus() === 409 ? stalePlanning() : { error: { code: "PHASE3_CYCLE_A_GPU_SELECTION_INVALID", message: "Invalid graphics-card selection" } }), { "content-type": "application/json" });
      const result = await host.local.cycleA.continueStartupDecision(body, { signal: controller.signal });
      if (controller.signal.aborted || res.destroyed || res.writableEnded) return;
      return send(res, result.status, JSON.stringify(result.body), { "content-type": "application/json", "cache-control": "no-store" });
    } catch (error) {
      if (controller.signal.aborted || res.destroyed || res.writableEnded) return;
      return send(res, 500, JSON.stringify({ error: { code: "LOCAL_MODEL_CONTEXT_UNAVAILABLE", message: "Model Unavailable" } }), { "content-type": "application/json", "cache-control": "no-store" });
    } finally { scope.release(); }
  };

  const routes = new Map([
    ["GET /_runtime/models", modelTargets],
    ["POST /_runtime/models/library", chooseLibrary],
    ["POST /_runtime/models/register", registerFile],
    ["GET /_runtime/models/remembered", remembered],
    ["DELETE /_runtime/models/local", disconnect],
    ["POST /_runtime/models/select", select],
    ["POST /_runtime/models/browse", browse],
    ["POST /_runtime/models/browse/gpu", browseGpu],
    ["POST /_runtime/models/browse/cancel", cancelPlanning],
    ["GET /_runtime/gpu/startup", gpuStartup],
    ["POST /_runtime/gpu/startup/continue", gpuStartupContinue],
  ]);

  return Object.freeze({
    async handle(req, res, url) {
      const route = routes.get(`${req.method} ${url.pathname}`);
      return route ? (await route(req, res)) !== false : false;
    },
  });
};
