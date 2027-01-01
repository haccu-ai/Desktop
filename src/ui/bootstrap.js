(() => {
  "use strict";

  const uiText = globalThis.__localUiText;
  const bundledMcpInventory = globalThis.__localUiBundledMcpInventory;
  const managedToolDefinitions = Array.isArray(globalThis.__localUiManagedTools) ? globalThis.__localUiManagedTools : [];
  const managedToolNames = new Set(managedToolDefinitions.map((definition) => definition?.name || definition?.function?.name).filter(Boolean));
  const managedHostToolNames = new Set([...managedToolNames].filter((name) => name.startsWith("host_")));
  const managedServerId = "local-ui-bundled-tools";
  const productName = globalThis.__localUiProduct?.name ?? "Local AI";
  function ui(key, variables = {}) {
    let value = uiText;
    for (const segment of key.split(".")) value = value?.[segment];
    if (typeof value !== "string" || !value) throw new Error(`Missing UI text constant: ${key}`);
    return value.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (token, name) => Object.hasOwn(variables, name) ? String(variables[name]) : token);
  }
  // Give a new composer a vendor conversation ID so llama can retain its
  // unsent text and attachments when the user opens a second tab.
  function selectInitialChat() {
    if (!["", "#", "#/"].includes(location.hash) || (location.search && location.search !== "?new_chat=true")) return false;
    let saved;
    try { saved = JSON.parse(localStorage.getItem("local-ui-chat-tabs-v1") || "{}"); } catch {}
    const hasOpenTabs = Object.values(saved || {}).some(records => Array.isArray(records) && records.length);
    const openTabs = Object.values(saved || {}).filter(Array.isArray).flat();
    const last = localStorage.getItem("mira-last-open-chat");
    const previous = openTabs.find(tab => tab?.id === last) || openTabs.at(-1);
    if (!location.search && previous?.id) {
      history.replaceState(history.state, "", "#/chat/" + encodeURIComponent(previous.id));
      return false;
    }
    if (!location.search && hasOpenTabs) return false;
    const url = new URL(location.href);
    url.searchParams.set("q", "");
    history.replaceState(history.state, "", url);
    return true;
  }
  const openedFreshDraft = selectInitialChat();
  const stockConfigStorageKey = "LlamaUi.config";
  const bootstrap = globalThis.__localUiBootstrap;
  bootstrap?.progress("bootstrap-script");
  globalThis.__miraConfigureStockTools({bundledMcpInventory, managedToolNames, managedServerId, productName, ui, stockConfigStorageKey});
  delete globalThis.__miraConfigureStockTools;

  function stockDisabledToolKeys() {
    try {
      const values = JSON.parse(localStorage.getItem("LlamaUi.disabledToolKeys") || "[]");
      return new Set(Array.isArray(values) ? values.filter((value) => typeof value === "string") : []);
    } catch {
      return new Set();
    }
  }
  function managedToolKey(name) {
    return `mcp-${managedServerId}:${name}`;
  }
  function managedToolIsEnabled(name) {
    return !stockDisabledToolKeys().has(managedToolKey(name));
  }
  function setManagedToolEnabled(name, enabled) {
    const disabled = stockDisabledToolKeys();
    const key = managedToolKey(name);
    if (enabled) disabled.delete(key);
    else disabled.add(key);
    localStorage.setItem("LlamaUi.disabledToolKeys", JSON.stringify([...disabled]));
  }
  function managedToolGroupIsEnabled(group) {
    return group.names.every(managedToolIsEnabled);
  }
  function setManagedToolGroupEnabled(group, enabled) {
    for (const name of group.names) setManagedToolEnabled(name, enabled);
  }
  function managedToolAvailableAtMode(name, accessMode) {
    if (name === "host_run") return accessMode === "full";
    if (["host_list", "host_read", "host_write"].includes(name)) return accessMode === "ask" || accessMode === "full";
    return true;
  }

  const originalFetch = window.fetch.bind(window);
  const turnTokens = new Map();
  const tokenContexts = new Map();
  const receiptSnapshots = new Map();
  const turnTimeouts = new Map();
  const pendingManagedHostCalls = new Map();
  let notifyManagedPermissionCards = () => {};
  let latestCompletionConversationId = "";
  let activeConversationId = "";
  // Local-UI renames write the new title straight into the vendor IndexedDB
  // store; the vendor's in-memory conversation state does not observe
  // external writes, so vendor-derived surfaces keep the pre-rename title
  // until reload. Every local-UI surface that derives thread titles reads the
  // latest local rename from this registry.
  const localConversationRenames = new Map();
  let turnContextProvider = null;
  const conference = import("/_runtime/ui/conference-models.js");
  let conferenceTurn = chatDefault => ({ modelIdentity: chatDefault });
  conference.then(module => { conferenceTurn = module.conferenceTurn; });
  const readTurn = (initialConversationId, submittedMessage) => {
    const context = turnContextProvider?.();
    return context && { ...context, ...conferenceTurn(context.modelIdentity, initialConversationId, submittedMessage) };
  };
  let modelPreparationObserver = null;
  globalThis.__miraBrowserSourceBridge.setComposerReadiness(() => {
    const identity = readTurn()?.modelIdentity;
    return typeof identity === "string" && identity.startsWith("mt1.");
  });
  let turnContextObserver = null;
  let historyChangedObserver = null;
  let modelCompletionObserver = null;

  function requestHeaders(input, init) {
    const headers = new Headers(typeof input === "object" && input?.headers ? input.headers : undefined);
    for (const [name, value] of new Headers(init?.headers || {}).entries()) headers.set(name, value);
    return headers;
  }

  async function requestText(input, init) {
    if (typeof init?.body === "string") return init.body;
    if (init?.body instanceof Blob) return await init.body.text();
    if (typeof input === "object" && typeof input?.clone === "function") return await input.clone().text();
    return "";
  }

  function browserPathError(code) { return new Error(code); }
  const browserPathUtf8Length = (value) => new TextEncoder().encode(value).byteLength;
  const browserPathCanonical = (value) => {
    if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw browserPathError("browser_path_request_mapping_mismatch");
      return JSON.stringify(value);
    }
    if (Array.isArray(value)) return `[${value.map(browserPathCanonical).join(",")}]`;
    if (typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${browserPathCanonical(value[key])}`).join(",")}}`;
    throw browserPathError("browser_path_request_mapping_mismatch");
  };
  const encodeBrowserPathId = (value) => {
    const encoded = typeof value === "string" ? `s:${value}` : Number.isSafeInteger(value) ? `n:${value}` : null;
    if (!encoded) throw browserPathError("browser_path_id_invalid");
    if (browserPathUtf8Length(encoded) > 512) throw browserPathError("browser_path_too_large");
    return encoded;
  };
  const browserPathSha256 = async (value) => Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))),
    (byte) => byte.toString(16).padStart(2, "0")
  ).join("");
  const browserPathSnapshotId = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
    .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

  const readBrowserPathStore = () => new Promise((resolve, reject) => {
    const open = indexedDB.open("LlamaUi");
    open.onerror = () => reject(browserPathError("browser_path_db_unavailable"));
    open.onsuccess = () => {
      const database = open.result;
      let transaction;
      try { transaction = database.transaction(["conversations", "messages"], "readonly"); }
      catch { database.close(); reject(browserPathError("browser_path_db_unavailable")); return; }
      const conversationRequest = transaction.objectStore("conversations").getAll();
      const messagesRequest = transaction.objectStore("messages").getAll();
      transaction.onerror = () => { database.close(); reject(browserPathError("browser_path_db_unavailable")); };
      transaction.oncomplete = () => { database.close(); resolve({ conversations: conversationRequest.result, records: messagesRequest.result }); };
    };
  });

  function resolveBrowserPath(records, sourceIds) {
    // The native source rows exist before the mounted sidebar catches up on
    // a fresh chat. Their actual convId owns correlation, not UI focus.
    const sourceKeys = new Set(sourceIds.filter(id => id !== null));
    const conversations = new Set(records.records.filter(record => record && sourceKeys.has(encodeBrowserPathId(record.id))).map(record => record.convId));
    if (conversations.size > 1) throw browserPathError("browser_path_wrong_conversation");
    const conversationId = [...conversations][0];
    if (typeof conversationId !== "string" || !conversationId) throw browserPathError("browser_path_conversation_missing");
    if (browserPathUtf8Length(conversationId) > 512) throw browserPathError("browser_path_too_large");
    const conversation = records.conversations.find(record => record.id === conversationId);
    if (!conversation) throw browserPathError("browser_path_conversation_missing");
    if (conversation.currNode === null || conversation.currNode === undefined) throw browserPathError("browser_path_curr_node_missing");
    const byId = new Map();
    for (const record of records.records) {
      if (!record) continue;
      const key = encodeBrowserPathId(record.id);
      if (byId.has(key)) throw browserPathError("browser_path_cycle");
      byId.set(key, record);
    }
    const path = [];
    const seen = new Set();
    let current = conversation.currNode;
    while (current !== null && current !== undefined) {
      const key = encodeBrowserPathId(current);
      if (seen.has(key)) throw browserPathError("browser_path_cycle");
      seen.add(key);
      const record = byId.get(key);
      if (!record) throw browserPathError("browser_path_parent_missing");
      if (record.convId !== conversationId) throw browserPathError("browser_path_wrong_conversation");
      path.push(record);
      if (record.parent !== null && record.parent !== undefined) {
        const parent = byId.get(encodeBrowserPathId(record.parent));
        if (!parent) throw browserPathError("browser_path_parent_missing");
        if (parent.convId !== conversationId) throw browserPathError("browser_path_wrong_conversation");
        if (Object.hasOwn(parent, "children") && (Array.isArray(parent.children) ? parent.children : []).filter((child) => encodeBrowserPathId(child) === key).length !== 1) throw browserPathError("browser_path_children_inconsistent");
      }
      current = record.parent;
      if (path.length > 8192) throw browserPathError("browser_path_too_large");
    }
    path.reverse();
    return { conversationId, conversation, byId, path };
  }

  async function buildBrowserPathSnapshot(body) {
    const sourceMessageIds = body.__mira_stock_source_message_ids_v1;
    delete body.__mira_stock_source_message_ids_v1;
    delete body.__mira_browser_path_v1;
    if (!Array.isArray(body.messages) || !Array.isArray(sourceMessageIds) || sourceMessageIds.length !== body.messages.length) throw browserPathError("browser_path_request_mapping_mismatch");
    const sourceIds = sourceMessageIds.map((value) => value === null ? null : encodeBrowserPathId(value));
    const { conversationId, conversation, byId, path } = resolveBrowserPath(await readBrowserPathStore(), sourceIds);
    // E19 vendor-faithful snapshot: the stock structural root row is not a
    // message row; exclude it so the first real message row is node 0 with a
    // null parent (the browser-path root law), keeping the chain byte-faithful
    // to the conversation tree beneath the root.
    const structuralRoot = path[0]?.type === "root" ? path[0] : null;
    const messagePath = structuralRoot ? path.slice(1) : path;
    const pendingAssistant = path.at(-1);
    if (pendingAssistant?.role !== "assistant" || pendingAssistant.parent === null || pendingAssistant.parent === undefined) throw browserPathError("browser_path_request_mapping_mismatch");
    const receiptParent = byId.get(encodeBrowserPathId(pendingAssistant.parent));
    if (!receiptParent) throw browserPathError("browser_path_parent_missing");
    let triggerUser = receiptParent;
    while (triggerUser.role !== "user") {
      if (triggerUser.parent === null || triggerUser.parent === undefined) throw browserPathError("browser_path_request_mapping_mismatch");
      triggerUser = byId.get(encodeBrowserPathId(triggerUser.parent));
      if (!triggerUser) throw browserPathError("browser_path_parent_missing");
    }
    const claimed = new Set();
    const positions = new Map();
    sourceIds.forEach((id,index)=>{
      if(id===null)return;
      const indexes=positions.get(id)??[];
      indexes.push(index);
      positions.set(id,indexes);
    });
    const nodes = await Promise.all(messagePath.map(async (record) => {
      const id = encodeBrowserPathId(record.id);
      const matches = positions.get(id) ?? [];
      const mayBeOmitted = record === pendingAssistant || record.type === "root" || (record.role === "system" && typeof record.content === "string" && record.content.trim().length === 0);
      if (matches.length > 1 || (matches.length === 0 && !mayBeOmitted)) throw browserPathError("browser_path_request_mapping_mismatch");
      const requestIndex = matches[0] ?? null;
      if (requestIndex !== null) claimed.add(requestIndex);
      const rawParent = record.parent === null || record.parent === undefined ? null : encodeBrowserPathId(record.parent);
      const parentId = structuralRoot !== null && record.parent === structuralRoot.id ? null : rawParent;
      return { id, parentId, role: record.type === "root" ? "structural-root" : record.role, requestIndex, requestMessageSha256: requestIndex === null ? null : await browserPathSha256(browserPathCanonical(body.messages[requestIndex])) };
    }));
    const snapshot = { version: 3, snapshotId: browserPathSnapshotId(), conversationId, currNodeId: encodeBrowserPathId(conversation.currNode), nodes, requestOnlyIndexes: body.messages.map((_, index) => index).filter((index) => !claimed.has(index)), messagesSha256: await browserPathSha256(browserPathCanonical(body.messages)), outputAssistantId: encodeBrowserPathId(pendingAssistant.id), receiptParentId: encodeBrowserPathId(receiptParent.id), triggerUserId: encodeBrowserPathId(triggerUser.id), triggerParentId: triggerUser.parent === null || triggerUser.parent === undefined ? null : (structuralRoot !== null && triggerUser.parent === structuralRoot.id ? null : encodeBrowserPathId(triggerUser.parent)) };
    // Keep the latest readable checkpoint on this exact history path.
    // It is not a chat turn and never enters the stock message payload.
    const bytes = browserPathUtf8Length(JSON.stringify(snapshot));
    if (bytes > 1_048_576) throw browserPathError("browser_path_too_large");
    for (let i = messagePath.indexOf(triggerUser) - 1; i >= 0; --i) {
      const value = messagePath[i].miraHandover;
      if (!["assistant","user"].includes(nodes[i].role) || typeof value !== "string" || !value.trim() ||
          value.includes("\0") || browserPathUtf8Length(value) > 65536) continue;
      if (bytes + browserPathUtf8Length(JSON.stringify({miraHandover:value})) <= 1_048_576)
        nodes[i].miraHandover = value;
      break;
    }
    return snapshot;
  }

  const persistedBrowserReceipt = (snapshot, coordinatorId) => globalThis.__miraPersistedBrowserReceipt(snapshot, coordinatorId, originalFetch);
  const cancellations = globalThis.__miraBrowserCancellation;

  function isToolResultContinuation(messages) {
    if (!Array.isArray(messages) || messages.length < 2) return false;
    let index = messages.length - 1;
    const resultIds = [];
    while (index >= 0 && messages[index]?.role === "tool") {
      if (typeof messages[index].tool_call_id !== "string" || !messages[index].tool_call_id) return false;
      resultIds.unshift(messages[index].tool_call_id);
      index -= 1;
    }
    const calls = messages[index]?.role === "assistant" && Array.isArray(messages[index]?.tool_calls) ? messages[index].tool_calls : [];
    return resultIds.length > 0 && calls.length === resultIds.length && calls.every((call, offset) => call?.id === resultIds[offset]);
  }

  function stockMcpTimeoutMs() {
    try {
      const config = JSON.parse(localStorage.getItem(stockConfigStorageKey) || "{}");
      const value = Math.round((Number(config.mcpRequestTimeoutSeconds) || 300) * 1000);
      return Number.isFinite(value) && value > 0 ? value : 300_000;
    } catch {
      return 300_000;
    }
  }

  async function rememberManagedHostCalls(response, conversationId, token) {
    try {
      const text = await response.text();
      const { completionToolCalls } = await import("/_runtime/ui/completion-tool-calls.js");
      const calls = completionToolCalls(text, response.headers.get("content-type") || "", managedHostToolNames);
      if (!token || turnTokens.get(conversationId) !== token) return;
      pendingManagedHostCalls.set(conversationId, calls);
      notifyManagedPermissionCards(conversationId, calls);
    } catch {
      if (token && turnTokens.get(conversationId) === token) pendingManagedHostCalls.set(conversationId, []);
    }
  }

  function postTurnCancel(conversationId, token) {
    void originalFetch("/_runtime/turns/cancel", {
      method: "POST",
      headers: { "content-type": "application/json", "x-conversation-id": conversationId, "x-turn-token": token },
      body: JSON.stringify({ reason: "browser-cancelled" }),
      keepalive: true
    }).catch(() => {});
  }

  const workspacePermissions = new Map([
    ["seam_list","host_list"],["seam_read","host_read"],["seam_create","host_write"],
    ["seam_edit","host_write"],["seam_command","host_run"],["seam_delegate","host_read"]
  ]);
  function applyTurnContext(body, context, conversationId) {
    body.reasoning_profile = context.reasoningProfile;
    body.project_id = context.activeProjectId;
    body.persona_ids = context.personaIds;
    if (context.previousReplies) body.__mira_previous_replies_v1 = context.previousReplies;
    if (context.speakerBudgets) body.__mira_speaker_budgets_v1 = context.speakerBudgets;
    if (context.discussion) body.__mira_discussion_v1 = true;
    if (context.personaTargets) body.__mira_persona_targets_v1 = context.personaTargets;
    body.access_mode = context.accessMode;
    delete body.__mira_seam_v1;
    const seam=conversationId && context.seam?.conversationId===conversationId ? context.seam : null;
    if(seam?.bound && context.accessMode==="full")
      body.__mira_seam_v1={workspaceId:seam.workspaceId,revision:seam.revision,
        ...(seam.coordinatorOnly?{coordinatorOnly:true}:{})};
    if (Array.isArray(body.tools)) {
      body.tools = body.tools.filter((definition) => {
        const name = definition?.function?.name;
        if (managedToolNames.has(name) && !managedToolIsEnabled(name)) return false;
        if (name==="mira_local_worker") return !seam && context.localAssistance===true;
        if (name==="seam_delegate" && seam?.coordinatorOnly) return false;
        if (workspacePermissions.has(name))
          return seam?.bound && context.accessMode==="full" && managedToolIsEnabled(workspacePermissions.get(name));
        return !managedHostToolNames.has(name) || (!seam && managedToolAvailableAtMode(name, context.accessMode));
      });
    }
  }

  async function claimToolInvocation(conversationId, turnToken, name, argumentsValue) {
    const response = await originalFetch("/_runtime/tool-claims", {
      method: "POST",
      headers: { "content-type": "application/json", "x-conversation-id": conversationId, "x-turn-token": turnToken },
      body: JSON.stringify({ name, arguments: argumentsValue })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || typeof result.claim !== "string") throw new Error(result.error?.message || `Tool claim failed with HTTP ${response.status}`);
    return result.claim;
  }


  async function claimManagedRequest(requestUrl, parsedBody, input, init) {
    if (requestUrl.pathname === "/_runtime/mcp") {
      const headers = requestHeaders(input, init);
      if (parsedBody?.method === "tools/call" && managedToolNames.has(parsedBody?.params?.name)) {
        const conversationId = activeConversationId || latestCompletionConversationId;
        const turnToken = turnTokens.get(conversationId);
        if (!conversationId || !turnToken) throw new Error("The managed tool call is not attached to a live turn");
        const argumentsValue = parsedBody.params.arguments || {};
        const claim = await claimToolInvocation(conversationId, turnToken, parsedBody.params.name, argumentsValue);
        parsedBody.params._meta = { ...(parsedBody.params._meta || {}), invocationClaim: claim };
        init = { ...init, headers, body: JSON.stringify(parsedBody) };
      } else init = { ...init, headers };
    }
    if (requestUrl.pathname === "/tools" && parsedBody?.tool?.startsWith("documents_")) {
      const conversationId = activeConversationId || latestCompletionConversationId;
      const turnToken = turnTokens.get(conversationId);
      if (!conversationId || !turnToken) throw new Error("The document tool call is not attached to a live turn");
      const claim = await claimToolInvocation(conversationId, turnToken, parsedBody.tool, parsedBody.params || {});
      const headers = requestHeaders(input, init);
      headers.set("x-invocation-claim", claim);
      init = { ...init, headers };
    }
    return init;
  }

  window.fetch = async (input, init) => {
    let requestUrl;
    try { requestUrl = new URL(typeof input === "string" || input instanceof URL ? input : input.url, location.href); }
    catch { return originalFetch(input, init); }
    const sameOrigin = requestUrl.origin === location.origin;
    let parsedBody = null;
    let bodyText = "";
    let completionTurnContext = null;
    let cancellationRequest = null;
    const method = (init?.method || (typeof input === "object" ? input.method : "") || "GET").toUpperCase();
    const threadExportPost = sameOrigin && method === "POST" && /^\/_runtime\/projects\/[^/]+\/exports$/.test(requestUrl.pathname);
    if (sameOrigin && (requestUrl.pathname.endsWith("/v1/chat/completions") || requestUrl.pathname === "/_runtime/mcp" || requestUrl.pathname === "/tools" || threadExportPost)) {
      try {
        bodyText = await requestText(input, init);
        if (bodyText) parsedBody = JSON.parse(bodyText);
      } catch {}
    }
    if (threadExportPost && parsedBody && typeof parsedBody === "object" && Array.isArray(parsedBody.messages) && typeof parsedBody.title === "string") {
      const renamed = activeConversationId ? localConversationRenames.get(activeConversationId) : null;
      if (renamed && renamed !== parsedBody.title) {
        parsedBody.title = renamed;
        init = { ...init, body: JSON.stringify(parsedBody) };
      }
    }
    try {
      if (sameOrigin && requestUrl.pathname === "/v1/stream") {
        if (method === "DELETE") await cancellations.stop(requestUrl.searchParams.get("conv_id") || "", activeConversationId);
        const headers = requestHeaders(input, init);
        const conversationId = activeConversationId || latestCompletionConversationId;
        if (conversationId) headers.set("X-Mira-Browser-Conversation-Id", conversationId);
        init = { ...init, headers };
      }
      if (sameOrigin && requestUrl.pathname.endsWith("/v1/chat/completions") && parsedBody) {
        const body = parsedBody;
        await modelPreparationObserver?.();
        const headers = requestHeaders(input, init);
        const conversationId = headers.get("x-conversation-id") || String(body.conversation_id || "");
        const continuation = isToolResultContinuation(body.messages);
        const previousToken = continuation && turnTokens.get(conversationId);
        const firstMessage = !continuation && Array.isArray(body.messages) &&
          !body.messages.some(message => message.role === "assistant") && body.messages.filter(message => message.role === "user").length === 1;
        const context = completionTurnContext = tokenContexts.get(previousToken) || readTurn(firstMessage ? conversationId : undefined, body.messages?.at(-1)) || null;
        const modelIdentity = context?.modelIdentity;
        if (typeof modelIdentity !== "string" || !modelIdentity) {
          return new Response(JSON.stringify({ error: { type: "model_unavailable", message: "The selected model is unavailable." } }), { status: 422, headers: { "content-type": "application/json" } });
        }
        body.model = modelIdentity;
        body.__mira_target_v1 = modelIdentity; // D4 (E19) — the product admission contract carries the canonical target identity.
        if (!continuation && conversationId) {
          const parent = init?.signal || (typeof input === "object" ? input.signal : undefined);
          cancellationRequest = cancellations.begin(conversationId, parent);
          init = { ...init, signal: cancellationRequest.signal };
        }
        // LlamaUi's stock tool continuation is not a new browser user turn.
        // Its assistant/tool entries are synthesized by the vendor agentic
        // flow and therefore deliberately have no IndexedDB source IDs.  The
        // existing turn token and gateway handoff own that continuation; only
        // new Pi user turns carry the browser-path admission snapshot.
        if (continuation) {
          delete body.__mira_stock_source_message_ids_v1;
          delete body.__mira_browser_path_v1;
          if (conversationId) headers.set("X-Mira-Browser-Conversation-Id", conversationId);
        } else {
          const browserSnapshot = await buildBrowserPathSnapshot(body);
          headers.set("X-Mira-Browser-Conversation-Id", browserSnapshot.conversationId);
          body.__mira_browser_path_v1 = browserSnapshot;
          if (cancellationRequest) cancellations.bind(cancellationRequest, browserSnapshot, body.continue_final_message === true);
        }
        if (conversationId) {
          latestCompletionConversationId = conversationId;
          if (continuation) {
            const token = turnTokens.get(conversationId);
            if (token) headers.set("x-turn-token", token);
            const timeout = turnTimeouts.get(conversationId);
            if (timeout) headers.set("x-stock-mcp-timeout-ms", String(timeout));
          } else {
            const timeout = stockMcpTimeoutMs();
            turnTimeouts.set(conversationId, timeout);
            headers.set("x-stock-mcp-timeout-ms", String(timeout));
            tokenContexts.delete(turnTokens.get(conversationId));
            turnTokens.delete(conversationId);
            pendingManagedHostCalls.delete(conversationId);
          }
        }
        body.__mira_cancelled_turns_v1 = cancellations.rows(body.__mira_browser_path_v1);
        if (!continuation && conversationId) await turnContextObserver?.({ conversationId: body.__mira_browser_path_v1.conversationId, context: completionTurnContext, signal: init?.signal || input?.signal });
        if (!context && Array.isArray(body.tools)) body.tools=body.tools.filter(tool=>tool?.function?.name!=="mira_local_worker");
        if (context) applyTurnContext(body, context, body.__mira_browser_path_v1?.conversationId ?? context.seam?.conversationId);
        init = { ...init, headers, body: JSON.stringify(body) };
        parsedBody = body;
      }
    } catch (error) {
      if (cancellationRequest) cancellations.finish(cancellationRequest);
      if (sameOrigin && requestUrl.pathname.endsWith("/v1/chat/completions") && parsedBody) return Promise.reject(error);
      // Leave non-JSON and unrelated requests exactly as the stock UI created them.
    }
    try {
      if (sameOrigin) init = await claimManagedRequest(requestUrl, parsedBody, input, init);
    } catch (error) {
      return Promise.reject(error);
    }
    // The stock UI carries the conversation id in the body (conversation_id);
    // mirror the server's header-then-body fallback so the managed permission
    // cards and turn bookkeeping attach to the right conversation.
    const completionConversationId = sameOrigin && requestUrl.pathname.endsWith("/v1/chat/completions")
      ? (requestHeaders(input, init).get("x-conversation-id") || (typeof parsedBody?.conversation_id === "string" && parsedBody.conversation_id ? parsedBody.conversation_id : ""))
      : "";
    // UI state is keyed by the authenticated browser snapshot's conversation,
    // while native transport tokens stay keyed by the vendor wire ID (which
    // may include the selected model suffix on later turns).
    const completionBrowserId = parsedBody?.__mira_browser_path_v1?.conversationId || completionConversationId;
    const submittedIdentity = parsedBody?.model;
    const signal = init?.signal || (typeof input === "object" ? input.signal : undefined);
    let responseToken = "";
    let cancelSent = false;
    let detachAbort;
    if (completionConversationId && signal) {
      const cancelCompletion = () => {
      if (responseToken && turnTokens.get(completionConversationId) !== responseToken) return;
      try { cancellations.remember(parsedBody?.__mira_browser_path_v1); }
      catch { console.error("MIRA_CANCELLATION_STATE_UNAVAILABLE"); }
      if (cancelSent) return;
      const token = responseToken || turnTokens.get(completionConversationId);
      if (!token) return;
      cancelSent = true;
      if (turnTokens.get(completionConversationId) === token) cancelWireTurn(completionConversationId);
      };
      detachAbort = () => signal.removeEventListener("abort", cancelCompletion);
      signal.addEventListener("abort", cancelCompletion, { once: true });
      if (signal.aborted) cancelCompletion();
    }
    const preflight = completionConversationId && parsedBody?.__mira_browser_path_v1 ? new AbortController() : null;
    if (preflight) void import("/_runtime/ui/completion-status.js").then(module => module.watchPreflight({ fetch: originalFetch, wireId: completionConversationId,
      conversationId: completionBrowserId, signal: AbortSignal.any([preflight.signal, ...(signal ? [signal] : [])]) })).catch(() => {});
    let response;
    try { response = await originalFetch(input, init); }
    catch (error) {
      detachAbort?.();
      if (cancellationRequest) cancellations.finish(cancellationRequest);
      if (completionConversationId) modelCompletionObserver?.({ conversationId: completionBrowserId, submittedIdentity, finished: false, modelMatched: false, preModelFailure: true });
      throw error;
    } finally { preflight?.abort(); }
    if (sameOrigin && requestUrl.pathname === "/v1/stream" && response.ok) {
      const resumedConversationId = requestHeaders(input, init).get("x-mira-browser-conversation-id") || requestUrl.searchParams.get("conv_id");
      if (resumedConversationId) {
        const observed = response.clone();
        void import("/_runtime/ui/completion-status.js").then(module => module.completionFinished(observed, null)).then(() => historyChangedObserver?.(resumedConversationId));
      }
    }
    if (completionConversationId) {
      responseToken = response.headers.get("x-turn-token") || "";
      if (responseToken) {
        turnTokens.set(completionConversationId, responseToken);
        tokenContexts.set(responseToken, completionTurnContext);
        if (response.ok && parsedBody?.__mira_browser_path_v1) completionTurnContext?.acceptTurn?.();
      }
      if (responseToken && parsedBody?.__mira_browser_path_v1 && !receiptSnapshots.has(responseToken)) receiptSnapshots.set(responseToken, parsedBody.__mira_browser_path_v1);
      void rememberManagedHostCalls(response.clone(), completionConversationId, responseToken);
      const observed = response.clone();
      const completion = import("/_runtime/ui/completion-status.js").then(module => module.completionFinished(observed, submittedIdentity));
      completionTurnContext?.observeReply?.(completion);
      void completion.then((result) => {
        if (result.finished || result.preModelFailure) detachAbort?.();
        if (cancellationRequest) cancellations.finish(cancellationRequest);
        modelCompletionObserver?.({ conversationId: completionBrowserId, submittedIdentity, ...result });
        if (!result.finished) return;
        cancellations.forget(parsedBody?.__mira_cancelled_turns_v1);
        const receiptSnapshot = receiptSnapshots.get(responseToken) || parsedBody?.__mira_browser_path_v1;
        void persistedBrowserReceipt(receiptSnapshot, response.headers.get("x-mira-coordinator-id") || "").finally(() => receiptSnapshots.delete(responseToken));
        tokenContexts.delete(responseToken);
        if (turnTokens.get(completionConversationId) !== responseToken) return;
        turnTokens.delete(completionConversationId);
        turnTimeouts.delete(completionConversationId);
        pendingManagedHostCalls.delete(completionConversationId);
      });
    }
    return response;
  };

  globalThis.__miraToolWireInstall.finish((conversationId, token, group) => {
    if (!token || turnTokens.get(conversationId) !== token) return;
    const calls = group.filter(call => managedHostToolNames.has(call.name))
      .map(({ id, name, args }) => ({ id, name, arguments: structuredClone(args) }));
    pendingManagedHostCalls.set(conversationId, calls);
  });

  const managedCallSubscribers = new Set();
  notifyManagedPermissionCards = (conversationId, calls) => {
    for (const subscriber of managedCallSubscribers) subscriber(conversationId, structuredClone(calls || pendingManagedHostCalls.get(conversationId) || []));
  };
  // The stock permission card belongs to a browser chat, but its tool calls
  // and token belong to one model-specific wire turn. Never pick another
  // chat's token, or guess between simultaneous turns for the same chat.
  function permissionWireId(id) {
    if (turnTokens.has(id)) return id;
    const matches = [...turnTokens].filter(([, token]) => receiptSnapshots.get(token)?.conversationId === id);
    return matches.length === 1 ? matches[0][0] : null;
  }
  function cancelWireTurn(id) {
    const token = turnTokens.get(id);
    turnTokens.delete(id);
    turnTimeouts.delete(id);
    pendingManagedHostCalls.delete(id);
    tokenContexts.delete(token);
    if (token) receiptSnapshots.delete(token);
    if (!token) return;
    postTurnCancel(id, token);
  }
  const earlyBridge = Object.freeze({
    openedFreshDraft,
    startupGraphicsDecision: globalThis.__localUiStartupGraphicsDecision,
    originalFetch,
    setModelPreparationObserver(observer) { modelPreparationObserver = typeof observer === "function" ? observer : null; },
    setTurnContextProvider(provider) { turnContextProvider = typeof provider === "function" ? provider : null; },
    setTurnContextObserver(observer) { turnContextObserver = typeof observer === "function" ? observer : null; },
    setHistoryChangedObserver(observer) { historyChangedObserver = typeof observer === "function" ? observer : null; },
    setModelCompletionObserver(observer) { modelCompletionObserver = typeof observer === "function" ? observer : null; },
    setActiveConversationId(id) { activeConversationId = String(id || ""); },
    recordConversationRename(id, name) { if (id && name) localConversationRenames.set(String(id), String(name)); },
    conversationRename(id) { return localConversationRenames.get(String(id || "")) || null; },
    getLatestCompletionConversationId() { return latestCompletionConversationId; },
    getManagedCalls(id) { return structuredClone(pendingManagedHostCalls.get(permissionWireId(id)) || []); },
    consumeManagedCall(id, call) {
      const conversationId = permissionWireId(id);
      if (!conversationId) return;
      const calls = pendingManagedHostCalls.get(conversationId) || [];
      const remaining = calls.filter((candidate) => candidate.id !== call?.id || candidate.name !== call?.name);
      pendingManagedHostCalls.set(conversationId, remaining);
      notifyManagedPermissionCards(conversationId, remaining);
    },
    subscribeManagedCalls(listener) { managedCallSubscribers.add(listener); return () => managedCallSubscribers.delete(listener); },
    cancelLiveTurn(conversationId) {
      const id = permissionWireId(conversationId);
      if (id) cancelWireTurn(id);
    },
    captureLiveTurn(conversationId) {
      const id = permissionWireId(conversationId);
      const token = id && turnTokens.get(id);
      if (!token) return null;
      const isCurrent = () => turnTokens.get(id) === token;
      return Object.freeze({ isCurrent, cancel() { if (isCurrent()) cancelWireTurn(id); } });
    },
    isManagedToolEnabled: managedToolIsEnabled,
    setManagedToolEnabled,
    isManagedToolAllowed: managedToolAvailableAtMode
  });
  import("/_runtime/ui/main.js").then((module) => {
    bootstrap?.progress("main-module");
    return module.start({ earlyBridge });
  }).catch((error) => {
    console.error("Mira UI module failed to load", error);
    bootstrap?.failed();
  });
})();
