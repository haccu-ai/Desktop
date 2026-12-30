(() => {
  const preBootstrapFetch = globalThis.fetch;
  const nativeBrowserFetch = preBootstrapFetch.bind(globalThis);
  const install = () => {
  "use strict";
  const nativeFetch = globalThis.fetch.bind(globalThis);
  const requestUrl = (input) => typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const requestMethod = (input, init) => String(init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  const localPost = (input, init, path) => { const url = new URL(requestUrl(input), location.href); return url.origin === location.origin && url.pathname === path && requestMethod(input, init) === "POST"; };
  let selectionCorrelation;
  async function retainCorrelation(response) {
    if (response.status !== 200) return;
    const body = await response.clone().json().catch(() => null);
    if (body?.cancelled === false && typeof body.selectionLease === "string" && typeof body.incarnationId === "string" && typeof body.uiRevision === "string") selectionCorrelation = { lease: body.selectionLease, incarnation: body.incarnationId, revision: body.uiRevision };
  }
  const planningPage = globalThis.__miraPlanningPage;
  const validPlanningPage = value => value && value.v === 1 && typeof value.incarnationId === "string" && typeof value.uiRevision === "string";
  const planningHeaders = (headers = undefined) => {
    if (!validPlanningPage(planningPage)) throw new Error("MIRA_PLANNING_IDENTITY_INVALID");
    const next = new Headers(headers); next.set("accept", "application/x-mira-local-planning-v1+ndjson"); next.set("x-mira-incarnation", planningPage.incarnationId); next.set("x-mira-ui-revision", planningPage.uiRevision); return next;
  };
  async function planningRequest(input, init = {}) {
    const [{ buildPlanningDialog }, { createCopy }] = await Promise.all([import("/_runtime/ui/dialogs.js"), import("/_runtime/ui/copy.js")]);
    const copy = createCopy(globalThis.__localUiText).ui;
    const trigger = document.activeElement;
    const {dialog, stage, cancel} = buildPlanningDialog(copy);
    let operation, cancelling = false, cancelSent = false;
    const requestCancel = async () => { if (!cancelling) { cancelling = true; cancel.disabled = true; stage.textContent = copy("modelPlanning.cancelling"); } if (!operation || cancelSent) return; cancelSent = true; await nativeBrowserFetch("/_runtime/models/browse/cancel", { method: "POST", headers: planningHeaders({ "content-type": "application/json" }), body: JSON.stringify({ operationId: operation.operationId, incarnationId: operation.incarnationId, uiRevision: operation.uiRevision }) }).catch(() => {}); };
    cancel.onclick = () => { requestCancel(); }; dialog.addEventListener("cancel", (event) => { event.preventDefault(); requestCancel(); });
    try {
      const response = await nativeBrowserFetch(input, { ...init, headers: planningHeaders(init.headers) });
      const contentType = response.headers.get("content-type") || "";
      if (/application\/json/i.test(contentType)) {
        const jsonResponse = response.clone(); const jsonReader = jsonResponse.body?.getReader(); let jsonBytes = 0; const jsonChunks = [];
        if (!jsonReader) throw new Error("MIRA_PLANNING_TRANSPORT_INVALID");
        try { for (;;) { const next = await jsonReader.read(); if (next.done) break; jsonBytes += next.value.byteLength; if (jsonBytes > 65536) throw new Error("MIRA_PLANNING_TRANSPORT_INVALID"); jsonChunks.push(next.value); } }
        catch (error) { await jsonReader.cancel(error).catch(() => {}); throw error; }
        finally { jsonReader.releaseLock?.(); }
        const jsonPayload = new Uint8Array(jsonBytes); let jsonOffset = 0;
        for (const chunk of jsonChunks) { jsonPayload.set(chunk, jsonOffset); jsonOffset += chunk.byteLength; }
        let body; try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(jsonPayload)); } catch { body = null; }
        const allowed = response.status === 200 ? body?.cancelled === true : [400, 403, 409, 413, 500].includes(response.status) && body?.error && typeof body.error.code === "string" && typeof body.error.message === "string";
        if (!allowed) throw new Error("MIRA_PLANNING_TRANSPORT_INVALID");
        return response;
      }
      if (!response.ok || !/application\/x-mira-local-planning-v1\+ndjson/i.test(contentType)) throw new Error("MIRA_PLANNING_TRANSPORT_INVALID");
      const reader = response.body?.getReader(); if (!reader) throw new Error("MIRA_PLANNING_TRANSPORT_INVALID"); const decoder = new TextDecoder("utf-8", { fatal: true }); const encoder = new TextEncoder(); let buffer = "", final, receivedBytes = 0;
      const stageText = frame => ({ "choosing-file": "", "checking-model": "checkingModel", "checking-resources": "checkingResources", fitting: "fitting", measuring: "measuring", "preparing-options": "preparingOptions", cancelling: "cancelling" }[frame.phase]);
      const exact = (frame, keys) => frame && typeof frame === "object" && !Array.isArray(frame) && Object.keys(frame).sort().join(",") === [...keys].sort().join(",");
      const consume = () => {
        let line;
        while ((line = buffer.indexOf("\n")) >= 0) {
          const raw = buffer.slice(0, line);
          buffer = buffer.slice(line + 1);
          if (!raw || encoder.encode(`${raw}\n`).byteLength > 65536) throw new Error("MIRA_PLANNING_FRAME_INVALID");
          const frame = JSON.parse(raw);
          if (frame?.v !== 1 || final) throw new Error("MIRA_PLANNING_FRAME_INVALID");
          if (frame.type === "start") {
            if (!exact(frame, ["v", "type", "operationId", "incarnationId", "uiRevision"]) ||
                operation || !validPlanningPage(frame) || !/^[A-Za-z0-9_-]{43}$/.test(frame.operationId) ||
                frame.incarnationId !== planningPage.incarnationId || frame.uiRevision !== planningPage.uiRevision) {
              throw new Error("MIRA_PLANNING_FRAME_INVALID");
            }
            operation = frame;
          } else if (frame.type === "progress") {
            const stageKey = stageText(frame);
            const validContext = frame.phase === "measuring"
              ? Number.isSafeInteger(frame.context) && frame.context > 0 : frame.context === null;
            if (!exact(frame, ["v", "type", "operationId", "phase", "context", "elapsedMs"]) ||
                !operation || frame.operationId !== operation.operationId || typeof stageKey !== "string" ||
                !Number.isSafeInteger(frame.elapsedMs) || frame.elapsedMs < 0 || !validContext) {
              throw new Error("MIRA_PLANNING_FRAME_INVALID");
            }
            if (cancelling || frame.phase === "choosing-file") continue;
            stage.textContent = copy(`modelPlanning.${stageKey}`, frame.phase === "measuring" ? { tokens: frame.context } : undefined);
            if (!dialog.open) {
              document.body.append(dialog);
              dialog.showModal();
              cancel.focus();
            }
          } else if (frame.type === "final") {
            if (!exact(frame, ["v", "type", "operationId", "status", "body"]) || !operation ||
                frame.operationId !== operation.operationId || ![200, 202, 400, 409, 500].includes(frame.status)) {
              throw new Error("MIRA_PLANNING_FRAME_INVALID");
            }
            final = frame;
          } else {
            throw new Error("MIRA_PLANNING_FRAME_INVALID");
          }
        }
      };
      const cleanupFailure = async error => {
        const cancellation = operation ? requestCancel() : Promise.resolve();
        const close = reader.cancel(error);
        await Promise.allSettled([cancellation, close]);
        throw error;
      };
      try {
        for (;;) { const next = await reader.read(); if (next.done) { buffer += decoder.decode(); consume(); break; } receivedBytes += next.value.byteLength; if (receivedBytes > 1048576) throw new Error("MIRA_PLANNING_FRAME_INVALID"); buffer += decoder.decode(next.value, { stream: true }); consume(); if (encoder.encode(buffer).byteLength > 65536) throw new Error("MIRA_PLANNING_FRAME_INVALID"); }
        if (!final || buffer || !operation) throw new Error("MIRA_PLANNING_FRAME_INVALID");
        return new Response(JSON.stringify(final.body), { status: final.status, headers: { "content-type": "application/json" } });
      } catch (error) { return cleanupFailure(error); }
    } finally { if (dialog.isConnected) { dialog.remove(); trigger?.focus?.(); } }
  }
  // F00-G2 — the shared GPU choice dialog (frozen visual vocabulary). It
  // resolves to the user's typed choice and performs no network call itself,
  // so the same dialog serves both the startup decision and the browse
  // continuation.
  async function gpuChoiceDialog(action) {
    const [{ buildGpuDialog }, { createCopy }] = await Promise.all([import("/_runtime/ui/dialogs.js"), import("/_runtime/ui/copy.js")]);
    const copy = createCopy(globalThis.__localUiText).ui;
    const {dialog, rows, remember, cancel, proceed} = buildGpuDialog(copy, action);
    document.body.append(dialog);
    dialog.showModal();
    const choice = await new Promise((resolve) => { cancel.onclick = () => resolve({ kind: "cancel" }); dialog.addEventListener("cancel", (event) => { event.preventDefault(); cancel.click(); }); proceed.onclick = () => { const ids = [...rows.querySelectorAll("input:checked")].map((node) => node.value); if (ids.length) resolve({ kind: "continue", selectedDeviceIds: ids, remember: remember.checked }); }; });
    dialog.remove(); return choice;
  }
  const continuation = (action, value, signal, rememberedId) => planningRequest("/_runtime/models/browse/gpu", { method: "POST", headers: { "content-type": "application/json", ...(rememberedId && {"x-mira-remembered-model":rememberedId}) }, body: JSON.stringify({ ...value, actionToken: action.actionToken, incarnationId: action.incarnationId, uiRevision: action.uiRevision }), signal });
  // F00-G2/G4 — the startup GPU decision, initiated at DOM-ready before any
  // local model browse. The decision is incarnation-scoped and server-owned:
  // every tab and reload re-attaches to the same pending or settled state,
  // a vanished browser never counts as a committed decision, and the wizard
  // is never shown twice after it completes.
  let startupState = null;
  function ensureStartupDecision() {
    const incarnation = validPlanningPage(planningPage) ? planningPage.incarnationId : null;
    if (startupState && startupState.incarnation === incarnation) return startupState.promise;
    const promise = (async () => {
      const response = await nativeBrowserFetch("/_runtime/gpu/startup", { method: "GET" });
      const body = await response.clone().json().catch(() => null);
      if (response.status === 200 && body?.kind === "selected") return true;
      if (response.status === 200 && body?.kind === "deferred") return body.kind;
      if (response.status === 202 && body?.kind === "gpu-choice") {
        let action = body;
        for (;;) {
          const choice = await gpuChoiceDialog(action);
          if (choice.kind === "cancel") {
            // F00-G2 (R2-003) — a cancelled wizard is a typed server-side
            // cancellation, not a silent client drop: the pending action is
            // unset on the server so the incarnation's decision state stays
            // honest (a vanished browser never counts as a decision either
            // way, but the server must not keep a CHOOSING action the user
            // explicitly dismissed).
            await nativeBrowserFetch("/_runtime/gpu/startup/continue", { method: "POST", headers: planningHeaders({ "content-type": "application/json" }), body: JSON.stringify({ kind: "cancel", actionToken: action.actionToken, incarnationId: action.incarnationId, uiRevision: action.uiRevision }) }).catch(() => {});
            return false;
          }
          const continued = await nativeBrowserFetch("/_runtime/gpu/startup/continue", { method: "POST", headers: planningHeaders({ "content-type": "application/json" }), body: JSON.stringify({ kind: "continue", actionToken: action.actionToken, incarnationId: action.incarnationId, uiRevision: action.uiRevision, selectedDeviceIds: choice.selectedDeviceIds, remember: choice.remember }) });
          const next = await continued.clone().json().catch(() => null);
          if (continued.status === 200 && next?.kind === "selected") return true;
          if (continued.status === 202 && next?.kind === "gpu-choice") { action = next; continue; }
          // F00-G2 (R2-003) — a stale answer means a sibling tab (or an
          // action timeout) moved the incarnation's decision first: re-
          // observe the server's authoritative state instead of assuming. A
          // settled decision unblocks this tab's browse; a fresh action
          // re-opens the wizard; a dead incarnation leaves it unset.
          const reobserved = await nativeBrowserFetch("/_runtime/gpu/startup", { method: "GET" }).catch(() => null);
          const rebody = reobserved ? await reobserved.clone().json().catch(() => null) : null;
          if (reobserved?.status === 200 && rebody?.kind === "selected") return true;
          if (reobserved?.status === 202 && rebody?.kind === "gpu-choice") { action = rebody; continue; }
          return false;
        }
      }
      return false;
    })().catch(() => false);
    // F00-G2 (R2-003) — a false result is not a settled decision: the
    // incarnation's state stays server-authoritative, and a deliberate
    // retry re-observes it (a fresh action after a cancel, the selected
    // state after a sibling tab committed) instead of replaying a stale
    // client-side cancellation.
    promise.then((settled) => { if (!settled && startupState?.promise === promise) startupState = null; }).catch(() => {});
    startupState = { incarnation, promise };
    return promise;
  }
  globalThis.fetch = async (input, init) => {
    if (localPost(input, init, "/_runtime/models/select")) {
      let body;
      try { body = JSON.parse(init?.body !== undefined ? init.body : input instanceof Request ? await input.clone().text() : ""); } catch {}
      if (body && typeof body.file === "string" && typeof body.profile === "string" && Object.keys(body).sort().join(",") === "file,profile") {
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        if (selectionCorrelation) { headers.set("x-mira-selection-lease", selectionCorrelation.lease); headers.set("x-mira-incarnation", selectionCorrelation.incarnation); headers.set("x-mira-ui-revision", selectionCorrelation.revision); }
        return nativeBrowserFetch(input, { ...init, headers });
      }
    }
    const browse = localPost(input, init, "/_runtime/models/browse"); const gpu = localPost(input, init, "/_runtime/models/browse/gpu");
    // F00-G5 — a local GGUF browse requires the server-selected GPU set: the
    // incarnation's startup decision is settled (or explicitly left unset)
    // before the browse request reaches the server. Unrelated requests are
    // untouched.
    if (browse && new Headers(init?.headers).get("x-mira-gpu-settings") !== "1") {
      if (!(await ensureStartupDecision())) {
        // F00-G2 (R2-003) — a cancelled (or lapsed) startup decision ends
        // this browse attempt with the server's own cancelled-browse shape:
        // no 202 wizard, no file chooser, no commit. A deliberate retry
        // re-observes the incarnation's real state and works normally.
        return new Response(JSON.stringify({ cancelled: true }), { status: 200, headers: { "content-type": "application/json" } });
      }
    }
    const initial = await (browse || gpu ? planningRequest(input, init) : nativeFetch(input, init));
    if (!browse || initial.status !== 202) { if (browse || gpu) await retainCorrelation(initial); return initial; }
    const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined); let response = initial;
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const rememberedId = headers.get("x-mira-remembered-model");
    let refreshed = false;
    while (response.status === 202) {
      const action = await response.clone().json();
      if (action?.kind !== "gpu-choice") return response;
      const choice = await gpuChoiceDialog(action);
      response = await continuation(action, choice, callerSignal, rememberedId);
      // Only renew a pre-commit chooser. Never replay a choice, a native
      // file picker, a model load or a request from a different page.
      if (!refreshed && response.status === 409 && !callerSignal?.aborted &&
          action.incarnationId === planningPage.incarnationId && action.uiRevision === planningPage.uiRevision &&
          (await response.clone().json()).error?.code === "PHASE3_CYCLE_A_ACTION_STALE") {
        if (choice.kind === "cancel") return new Response(JSON.stringify({cancelled:true}),{headers:{"content-type":"application/json"}});
        if (rememberedId) {
          refreshed = true;
          response = await planningRequest("/_runtime/models/browse",{method:"POST", headers, signal:callerSignal});
        }
      }
    }
    await retainCorrelation(response); return response;
  };
  const whenReady = () => document.readyState === "loading" ? new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve, { once: true })) : Promise.resolve();
  // The model offer shares this decision so only one first-run dialog is open.
  globalThis.__localUiStartupGraphicsDecision = whenReady().then(() => ensureStartupDecision()).catch(() => false);
  };
  // The frozen bootstrap captures its originalFetch for the mounted MIRA API.
  // Install before that capture, so both that API and later vendor wrappers
  // delegate to this single bridge. Unrelated requests remain untouched.
  install();
})();
