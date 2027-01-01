/* C-R7 — live tool-turn browser IDs and completion receipt.
 * Nonvisual S-UI-HOST contribution; loads before tool-wire-adapter.js and
 * installs exactly one frozen helper global that the adapter captures and
 * deletes at installation. Readonly IndexedDB observation of the existing
 * LlamaUi conversations/messages stores only; no database writes, no turn
 * controller, no durable store.
 */
(() => {
  "use strict";
  const DB_NAME = "LlamaUi";
  const ENCODED_ID = /^(?:s:.+|n:(?:0|[1-9][0-9]*))$/u;
  const MAX_ID_BYTES = 512;
  const MAX_CALLS = 128;
  const MAX_STEERING_CHARS = 16384;
  const MAX_METADATA_BYTES = 1048576;
  const RECEIPT_PATH = "/_runtime/browser/pi-correlation/receipt";
  const ACK_WINDOW_MS = 5000;
  const ACK_INTERVAL_MS = 50;
  const fail = (code) => Object.assign(new Error(code), { code });
  const utf8 = (value) => new TextEncoder().encode(value).length;
  const validEncodedId = (value) => typeof value === "string" && ENCODED_ID.test(value) && utf8(value) <= MAX_ID_BYTES;
  // C-R7: the browser conversation ID is the raw nonempty browser conversation
  // identifier (the IndexedDB conversations key and row.convId), bounded to
  // MAX_ID_BYTES UTF-8 bytes. It is NOT s:/n: encoded; message/tree row IDs are.
  const validRawId = (value) => typeof value === "string" && value.length > 0 && utf8(value) <= MAX_ID_BYTES;
  // Existing s:/n: wire encoding of a raw vendor row ID (the bootstrap
  // encodeBrowserPathId rule); decodeRowId inverts it for IndexedDB key lookup.
  const encodeRowId = (value) => (typeof value === "string" ? `s:${value}` : Number.isSafeInteger(value) ? `n:${value}` : null);
  const decodeRowId = (value) => (typeof value === "string" && value.startsWith("s:") ? value.slice(2)
    : typeof value === "string" && ENCODED_ID.test(value) ? Number(value.slice(2)) : null);
  const plainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const canonicalize = (value) => {
    if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw fail("MIRA_BROWSER_PATH_CANONICAL");
      return JSON.stringify(value);
    }
    if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
    if (typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`).join(",")}}`;
    throw fail("MIRA_BROWSER_PATH_CANONICAL");
  };
  const deepEqual = (a, b) => canonicalize(a) === canonicalize(b);
  const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const sha256Hex = async (text) => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  };
  const openDb = () => new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME);
    request.onupgradeneeded = () => { reject(fail("MIRA_BROWSER_PATH_UPGRADE")); request.onerror = null; };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || fail("MIRA_BROWSER_PATH_DB"));
    request.onblocked = () => reject(fail("MIRA_BROWSER_PATH_DB"));
  });
  const getInTx = (tx, store, key) => new Promise((resolve, reject) => {
    const request = tx.objectStore(store).get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || fail("MIRA_BROWSER_PATH_DB"));
  });
  const normalizeRowCalls = (row) => {
    if (!row.toolCalls) return [];
    let parsed;
    try { parsed = JSON.parse(row.toolCalls); } catch { throw fail("MIRA_BROWSER_PATH_ROWS"); }
    if (!Array.isArray(parsed)) throw fail("MIRA_BROWSER_PATH_ROWS");
    return parsed.map((entry) => {
      const args = entry?.function?.arguments;
      if (!entry || typeof entry.id !== "string" || !entry.id
        || entry.type !== "function" || typeof entry.function?.name !== "string"
        || typeof args !== "string") throw fail("MIRA_BROWSER_PATH_ROWS");
      let object;
      try { object = JSON.parse(args); } catch { throw fail("MIRA_BROWSER_PATH_ROWS"); }
      if (!plainObject(object)) throw fail("MIRA_BROWSER_PATH_ROWS");
      return { id: entry.id, name: entry.function.name, arguments: object };
    });
  };
  const messageCalls = (message) => {
    if (!plainObject(message)) throw fail("MIRA_BROWSER_PATH_MESSAGES");
    if (message.role !== "assistant" || !Array.isArray(message.tool_calls)) throw fail("MIRA_BROWSER_PATH_MESSAGES");
    return message.tool_calls.map((entry) => {
      const args = entry?.function?.arguments;
      if (!plainObject(entry) || typeof entry.id !== "string" || !entry.id
        || entry.type !== "function" || typeof entry.function?.name !== "string"
        || typeof args !== "string") throw fail("MIRA_BROWSER_PATH_MESSAGES");
      let object;
      try { object = JSON.parse(args); } catch { throw fail("MIRA_BROWSER_PATH_MESSAGES"); }
      if (!plainObject(object)) throw fail("MIRA_BROWSER_PATH_MESSAGES");
      return { id: entry.id, name: entry.function.name, arguments: object };
    });
  };
  const validateContinuationArgs = ({ browserConversationId, previousAssistantId, triggerUserId, calls, messages, signal }) => {
    if (!validRawId(browserConversationId)) throw fail("MIRA_BROWSER_PATH_ARGS");
    if (!validEncodedId(previousAssistantId) || !validEncodedId(triggerUserId)) throw fail("MIRA_BROWSER_PATH_ARGS");
    if (!Array.isArray(calls) || calls.length < 1 || calls.length > MAX_CALLS) throw fail("MIRA_BROWSER_PATH_ARGS");
    const seen = new Set();
    for (const call of calls) {
      if (!plainObject(call) || Object.keys(call).sort().join(",") !== "arguments,id,name"
        || typeof call.id !== "string" || !call.id || typeof call.name !== "string" || !call.name
        || !plainObject(call.arguments) || seen.has(call.id)) throw fail("MIRA_BROWSER_PATH_ARGS");
      seen.add(call.id);
    }
    if (!Array.isArray(messages) || !messages.length) throw fail("MIRA_BROWSER_PATH_ARGS");
    if (!(signal === undefined || (signal && typeof signal.aborted === "boolean" && typeof signal.throwIfAborted === "function"))) throw fail("MIRA_BROWSER_PATH_ARGS");
  };
  async function captureContinuation(request) {
    const { browserConversationId, previousAssistantId, triggerUserId, calls, messages, signal } = request ?? {};
    validateContinuationArgs(request ?? {});
    signal?.throwIfAborted();
    const db = await openDb();
    try {
      const tx = db.transaction(["conversations", "messages"], "readonly");
      tx.onerror = () => {};
      const conversation = await getInTx(tx, "conversations", browserConversationId);
      // Same currNode domain as the snapshot builder: any non-null IndexedDB key
      // (raw string UUID or safe integer); the row walk encodes and validates it.
      if (!conversation || conversation.currNode === null || conversation.currNode === undefined) throw fail("MIRA_BROWSER_PATH_ROWS");
      // Walk the bounded parent chain by exact keys inside this one snapshot:
      // pending assistant, then the tool rows in reverse, then the assistant.
      const rows = [];
      let row = await getInTx(tx, "messages", conversation.currNode);
      // One optional plain user row (native steering) may sit between the last
      // tool row and the pending assistant; detected by role at depth 1.
      let total = calls.length + 2;
      for (let i = 0; i < total; i += 1) {
        if (!plainObject(row)) throw fail("MIRA_BROWSER_PATH_ROWS");
        if (i === 1 && row.role === "user") total += 1;
        // Vendor rows carry raw IDs; the C-R7 wire domain is the existing
        // s:/n: encoding of those raw values, so every comparison here runs
        // on the encoded form while key lookups stay on the raw parent.
        const last = i === total - 1;
        const rowId = encodeRowId(row.id), parentId = last ? null : encodeRowId(row.parent);
        if (row.convId !== browserConversationId || !validEncodedId(rowId)
          || (!last && !validEncodedId(parentId))) throw fail("MIRA_BROWSER_PATH_ROWS");
        for (const seen of rows) if (seen.id === rowId) throw fail("MIRA_BROWSER_PATH_ROWS");
        rows.push({ id: rowId, parent: parentId, role: row.role, content: row.content, toolCalls: row.toolCalls, toolCallId: row.toolCallId, children: row.children, extra: row.extra });
        if (last) break;
        row = await getInTx(tx, "messages", row.parent);
      }
      const steered = rows.length === calls.length + 3;
      const pending = rows[0];
      const steerRow = steered ? rows[1] : null;
      const offset = steered ? 2 : 1;
      const toolRows = rows.slice(offset, offset + calls.length).reverse();
      const preceding = rows[offset + calls.length];
      const childLinked = (item, id) => Array.isArray(item.children) && item.children.some((child) => encodeRowId(child) === id);
      const lastTool = toolRows[toolRows.length - 1];
      const afterLastTool = steerRow ?? pending;
      if (steerRow && (steerRow.role !== "user" || steerRow.id === triggerUserId
        || typeof steerRow.content !== "string" || !steerRow.content.trim() || steerRow.content.length > MAX_STEERING_CHARS
        || steerRow.toolCalls || steerRow.toolCallId
        || !(steerRow.extra === undefined || steerRow.extra === null || (Array.isArray(steerRow.extra) && !steerRow.extra.length))
        || steerRow.parent !== lastTool.id || pending.parent !== steerRow.id
        || !childLinked(steerRow, pending.id))) throw fail("MIRA_BROWSER_PATH_ROWS");
      if (pending.role !== "assistant" || pending.content !== "" || pending.toolCalls
        || preceding.role !== "assistant" || preceding.id !== previousAssistantId
        || toolRows.some((item, index) => item.role !== "tool" || item.toolCallId !== calls[index].id
          || item.parent !== (index === 0 ? previousAssistantId : toolRows[index - 1].id)
          || !childLinked(item, index === calls.length - 1 ? afterLastTool.id : toolRows[index + 1].id)
          || !childLinked(preceding, toolRows[0].id))) throw fail("MIRA_BROWSER_PATH_ROWS");
      if (!deepEqual(normalizeRowCalls(preceding), calls)) throw fail("MIRA_BROWSER_PATH_ROWS");
      // The supplied messages must end with that exact assistant group and one
      // tool result per call, in order; nothing is inferred or re-fetched.
      const tail = messages.slice(-1 - calls.length);
      if (tail.length !== 1 + calls.length || !deepEqual(messageCalls(tail[0]), calls)
        || tail.slice(1).some((message, index) => !plainObject(message) || message.role !== "tool" || message.tool_call_id !== calls[index].id)) throw fail("MIRA_BROWSER_PATH_MESSAGES");
      signal?.throwIfAborted();
      const metadata = {
        version: 1,
        snapshotId: b64url(crypto.getRandomValues(new Uint8Array(16))),
        conversationId: browserConversationId,
        triggerUserId,
        previousAssistantId,
        tools: toolRows.map((item, index) => ({ id: item.id, parentId: index === 0 ? previousAssistantId : toolRows[index - 1].id, toolCallId: item.toolCallId })),
        outputAssistantId: pending.id,
        receiptParentId: steerRow ? steerRow.id : lastTool.id,
        messagesSha256: "",
      };
      if (steerRow) metadata.steering = { id: steerRow.id, text: steerRow.content };
      const canonical = canonicalize(messages);
      metadata.messagesSha256 = await sha256Hex(canonical);
      signal?.throwIfAborted();
      if (utf8(canonicalize(metadata)) > MAX_METADATA_BYTES) throw fail("MIRA_BROWSER_PATH_TOO_LARGE");
      if (steerRow) {
        const digest = await sha256Hex(canonicalize({role:"user", content:steerRow.content}));
        signal?.throwIfAborted();
        globalThis.__miraBrowserCancellation?.steer?.(request.wireId, metadata, digest);
      }
      return Object.freeze(metadata);
    } finally {
      db.close();
    }
  }
  async function acknowledge({ path, coordinatorId, fetch } = {}) {
    // Capture immutable scalar IDs before the finished browser run is deleted.
    if (!plainObject(path) || typeof coordinatorId !== "string" || !coordinatorId
      || typeof fetch !== "function"
      || !validRawId(path.conversationId) || !validEncodedId(path.triggerUserId)
      || !validEncodedId(path.outputAssistantId) || !validEncodedId(path.receiptParentId)
      || typeof path.snapshotId !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(path.snapshotId)) return;
    const observed = async () => {
      const db = await openDb();
      try {
        const tx = db.transaction(["conversations", "messages"], "readonly");
        const conversation = await getInTx(tx, "conversations", path.conversationId);
        const output = await getInTx(tx, "messages", decodeRowId(path.outputAssistantId));
        const parent = await getInTx(tx, "messages", decodeRowId(path.receiptParentId));
        if (!conversation || !plainObject(output) || encodeRowId(output.parent) !== path.receiptParentId) return false;
        if (plainObject(parent) && Array.isArray(parent.children)
          && !(parent.children.length === 1 && encodeRowId(parent.children[0]) === path.outputAssistantId)) return false;
        return true;
      } finally {
        db.close();
      }
    };
    const post = async () => {
      const body = JSON.stringify(Object.freeze({
        version: 1,
        snapshotId: path.snapshotId,
        coordinatorId,
        conversationId: path.conversationId,
        triggerUserId: path.triggerUserId,
        outputAssistantId: path.outputAssistantId,
        receiptParentId: path.receiptParentId,
      }));
      const response = await fetch(RECEIPT_PATH, {
        method: "POST",
        headers: { "content-type": "application/json", accept:"application/vnd.haccu.checkpoint+json" },
        body,
      }).catch(() => null);
      if (!response) return null; // lost acknowledgement: retry within the window
      if (response.status === 200) {
        const saved = await globalThis.__miraPersistedBrowserReceipt?.saveCheckpoint?.(path,response);
        return saved === false ? 200 : 204;
      }
      await response.body?.cancel?.();
      return response.status;
    };
    const deadline = Date.now() + ACK_WINDOW_MS;
    for (;;) {
      try {
        if (await observed()) {
          const status = await post();
          if (status === 204 || status === 409) return; // exact stop states
        }
      } catch {
        return; // network/DB failure ends the bounded observation
      }
      if (Date.now() >= deadline) return;
      await new Promise((resolve) => setTimeout(resolve, ACK_INTERVAL_MS));
    }
  }
  async function threadHeaders() {
    const { createThreads } = await import("/_runtime/ui/threads.js");
    const { displayName } = createThreads({});
    const db = await openDb();
    try {
      const store = db.transaction("conversations").objectStore("conversations");
      const rows = await new Promise((resolve, reject) => {
        const request = store.getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return rows.filter(row => validRawId(row.id) && row.currNode != null)
        .map(row => [row.id, String(row.miraExplicitName === row.name ? row.name : displayName(row.id, row.name, "") || "").slice(0, 256), encodeRowId(row.currNode)]);
    } finally { db.close(); }
  }
  globalThis.__miraBrowserTurnPath = Object.freeze({ captureContinuation, acknowledge, threadHeaders });
})();
