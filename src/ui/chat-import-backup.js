import { showDialogConfirmation, toggleBulkRows, reflectBulkChoice, buildScrollingBody, buildButton, buildChoice, buildDropdownChevron, buildHeading, buildLineItemCard, buildList, buildStatus, updateStatus } from "./style-central.js";
import { selectedReports } from "./report-portability.js";
import { fillText, identityOf } from "./chat-import-select.js";

// Back up everything (O3, D12, D14): the dialog's tick list, built from the host's owners and this browser's
// chats and settings, and the save: a job, this browser's chats and settings in batches, then the archive.

// Slice encoded JSON on Unicode boundaries. Even a piece of escaped text
// stays below the HTTP batch limit when the envelope is encoded again.
const encoder = new TextEncoder();
const checksum = async (bytes) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
  (byte) => byte.toString(16).padStart(2, "0")).join("");
export async function sendRecord(jobId, batch, id, record, send, framed = false) {
  const body = { chats: [record] }, raw = JSON.stringify(body), bytes = encoder.encode(raw);
  if (!framed && bytes.length <= 16 * 1024 ** 2) return send(body);
  if (bytes.length > 256 * 1024 ** 2) throw new Error("MIRA_CHAT_IMPORT_TOO_LARGE");
  const digest = await checksum(bytes);
  let ordinal = 0, response;
  for (let offset = 0; offset < bytes.length;) {
    let end = Math.min(offset + 7 * 1024 ** 2, bytes.length);
    while (end < bytes.length && (bytes[end] & 192) === 128) end -= 1;
    const text = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true }).decode(bytes.subarray(offset, end));
    response = await send({ part: { version: 1, jobId, id, batch, length: bytes.length, digest, ordinal, offset, text } });
    ordinal += 1;
    offset = end;
  }
  return response;
}
export async function receiveRecord(jobId, batch, pieces, fetchPart, identify = value => value.conversationId ?? value.conversation?.id) {
  let text = "", bytes = 0, first;
  for (let piece = 0; piece < pieces; piece += 1) {
    const part = await fetchPart(piece);
    first ??= part;
    if (part.version !== 1 || part.jobId !== jobId || part.batch !== batch || part.piece !== piece || part.pieces !== pieces ||
        part.offset !== bytes || part.id !== first.id || part.digest !== first.digest || part.length !== first.length ||
        !part.text || part.length > 256 * 1024 ** 2) throw new Error("MIRA_CHAT_IMPORT_CHANGED");
    text += part.text;
    bytes += encoder.encode(part.text).length;
    if (bytes > part.length) throw new Error("MIRA_CHAT_IMPORT_TOO_LARGE");
  }
  if (bytes !== first.length || await checksum(encoder.encode(text)) !== first.digest) throw new Error("MIRA_CHAT_IMPORT_CHANGED");
  const value = JSON.parse(text);
  if (identify(value) !== first.id) throw new Error("MIRA_CHAT_IMPORT_CHANGED");
  return value;
}

const BASE = "/_runtime/backups", LIMIT = 8 * 1024 ** 3, LATEST = 20;
const KINDS = ["chats", "projects", "portfolios", "sources", "personas", "models", "chatSettings", "computer", "indices"];
const KIND_META = { chats: "chatsMeta", projects: "projectsMeta", portfolios: "portfoliosMeta", sources: "sourcesMeta", personas: "personasMeta", models: "modelsMeta", computer: "computerMeta" };
export const INTERFACE_KEYS = ["local-ui-chat-tabs-v1", "mira-last-open-chat", "mira.draftModelIdentity.v1", "LlamaUi.disabledToolKeys"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const formatSize = (bytes) => {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
};
export const longDate = (ms) => { const at = new Date(ms || Date.now()); return `${at.getDate()} ${MONTHS[at.getMonth()]} ${at.getFullYear()}`; };
// A count of 0 is left out with its separator ("3 chats, 0 documents" reads "3 chats").
export const withoutZeros = (value) => {
  const parts = value.split(/( · |, )/);
  let out = "";
  for (let index = 0; index < parts.length; index += 2) if (!/^0(?!\d)/.test(parts[index])) out += (out ? parts[index - 1] ?? "" : "") + parts[index];
  return out;
};
const readStorage = (key) => { try { return localStorage.getItem(key); } catch { return null; } };

// The interface's own settings export (A21): its config without the API key or any MCP server's headers.
export function settingsExport() {
  let config = null, overrides = [];
  try { config = JSON.parse(readStorage("LlamaUi.config") ?? "null"); } catch { config = null; }
  if (!config || typeof config !== "object") return null;
  try { overrides = JSON.parse(readStorage("LlamaUi.userOverrides") ?? "[]"); } catch { overrides = []; }
  const { apiKey, ...rest } = config;
  if ("mcpServers" in rest) { try { rest.mcpServers = JSON.stringify(JSON.parse(rest.mcpServers).map(({ headers, ...server }) => server)); } catch { delete rest.mcpServers; } }
  return { config: rest, timestamp: Date.now(), userOverrides: Array.isArray(overrides) ? overrides : [], version: 1 };
}
export const interfacePreferences = () => Object.fromEntries(INTERFACE_KEYS.map((key) => [key, readStorage(key)]).filter(([, value]) => value !== null));

async function createSelection(selection, state) {
  // Reserve the existing upload ID before any host file is copied. Cancel
  // can now address the same operation during capture and after admission.
  const { signal } = state.controller;
  const { uploadId } = await call("", { method:"POST", body:{ begin:true } });
  try {
    signal.throwIfAborted();
    state.job = uploadId;
    return await sendRecord(uploadId, 0, "selection", { id:"selection", value:selection }, body => {
      signal.throwIfAborted();
      return call("", { method:"POST", body });
    }, true);
  } catch (error) {
    await call(`/${uploadId}`, { method:"DELETE" }).catch(() => {});
    throw error;
  }
}

async function call(path, { method = "GET", body, signal, metadata } = {}) {
  const response = await fetch(BASE + path, { method, signal, headers: metadata ? { accept: "application/x-ndjson" } : body === undefined ? undefined : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (metadata && response.ok && response.headers.get("content-type") === "application/x-ndjson") return metadata(response, BASE + path);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error?.code ?? "MIRA_CHAT_IMPORT_FAILED"), { code: data.error?.code, text: data.error?.text });
  return data;
}
// The save answers with lines of JSON: progress, then the outcome or an error.
async function save(job, fileName, onProgress, signal) {
  const response = await fetch(`${BASE}/${job}/save`, { method: "POST", signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ fileName }) });
  if (!response.ok || !response.body) { const data = await response.json().catch(() => ({})); throw Object.assign(new Error(data.error?.code ?? "MIRA_CHAT_IMPORT_FAILED"), { text: data.error?.text }); }
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = "", outcome = null;
  for (;;) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines.filter(Boolean)) {
      const item = JSON.parse(line);
      if (item.progress) onProgress(item.progress);
      if (item.error) throw Object.assign(new Error(item.error.code), { code: item.error.code, text: item.error.text });
      if (item.done) outcome = item.done;
    }
    if (done) break;
  }
  return outcome ?? {};
}

export function createBackupDialog({ metadata, ui, createAppModal, createRightPaneElement, createRightPaneField, store, onClosed = () => {} }) {
  const text = (key, values) => fillText(ui(`chatImport.${key}`), values);
  const dialog = createAppModal("local-ui-backup-dialog", { size: "large" });
  const { body, holder } = buildScrollingBody();
  const header = document.createElement("div"), footer = document.createElement("div");
  header.className = "mira-dialog__header local-ui-model-heading"; footer.className = "mira-dialog-actions--end local-ui-export-footer";
  const title = buildHeading("panel"), closeButton = buildButton("×", { variant: "closeArchive" }), status = buildStatus({ collapse: true, className: "local-ui-backup-status" });
  closeButton.setAttribute("aria-label", ui("common.close"));
  header.append(title, closeButton); body.append(header, holder, status, footer); dialog.append(body);
  let run = null;

  const say = (value, error) => updateStatus(status, value, error);
  const button = (label, variant, click) => { const item = buildButton(label, { variant }); item.addEventListener("click", click); return item; };
  let notice = null;
  function endNotice() {
    if (!notice) return;
    const { clear, element } = notice;
    notice = null;
    clear();
    element.remove();
    onClosed();
  }
  function close() {
    if (!run) return;
    run.controller.abort();
    if (run?.job) void call(`/${run.job}`, { method: "DELETE" }).catch(() => {});
    run = null;
    if (dialog.open) dialog.close();
    onClosed();
  }
  closeButton.addEventListener("click", close);
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); close(); });

  // The kinds and their items, from the host's owners and this browser's chats and settings.
  async function contents(only, signal) {
    const hosted = (await call("/contents", { signal, metadata })).kinds;
    const hostItem = (kind, id) => hosted.find((row) => row.kind === kind)?.items.find((item) => item.id === id);
    const chats = (await store.listChats()).sort((a, b) => b.at - a.at).map((chat) => {
      const host = hostItem("chats", chat.id);
      return { kind: "chats", id: chat.id, label: chat.name, at: chat.at, bytes: chat.bytes + (host?.bytes ?? 0),
        meta: text("backup.chatMeta", { project: host?.meta?.values?.project ?? text("select.unsorted"), date: longDate(chat.at) }) };
    });
    const settings = [];
    const config = readStorage("LlamaUi.config");
    if (config) settings.push({ kind: "chatSettings", id: "chatInterface", label: text("backup.chatInterface"), meta: text("backup.chatInterfaceMeta"), bytes: config.length });
    const prefs = JSON.stringify(interfacePreferences());
    if (prefs !== "{}") settings.push({ kind: "chatSettings", id: "interface", label: text("backup.interface"), meta: text("backup.interfaceMeta"), bytes: prefs.length });
    const items = (kind) => kind === "chats" ? chats : kind === "chatSettings" ? settings : (hosted.find((row) => row.kind === kind)?.items ?? []).map((item) => ({
      ...item, label: item.name ?? text(item.labelKey), meta: item.meta?.key ? withoutZeros(text(item.meta.key, { n: item.meta.values ?? [] })) : item.meta?.description ?? "" }));
    return KINDS.filter((kind) => !only || only.includes(kind)).map((kind) => ({ kind, items: items(kind).map((item) => ({ ...item, ticked: true })) })).filter((row) => row.items.length);
  }
  const kindMeta = (row, items = row.items) => {
    const key = KIND_META[row.kind];
    if (!key) return "";
    return withoutZeros(text(`backup.${key}`, { n: items.length, size: formatSize(items.reduce((sum, item) => sum + item.bytes, 0)) }));
  };
  // The tick list is a tree: Back up everything shows each kind over its items; a page's Export (O29) shows its
  // items over their chats and documents. Only leaves are ticked; an item with children is chosen while any of
  // its leaves is, and a node shown in two places (a chat filed in two projects) is one node.
  // A persona is a leaf of its own as well as over its documents, so it can be exported with none of them.
  const leaves = (node) => node.children?.length ? [...(node.ownLeaf ? [node] : []), ...node.children.flatMap(leaves)] : [node];
  function ticked() {
    const chosen = new Map();
    const walk = (node) => {
      if (!node.children?.length) { if (node.ticked) chosen.set(`${node.kind}:${node.id}`, node); return; }
      if (!leaves(node).some((leaf) => leaf.ticked)) return;
      if (!node.group) chosen.set(`${node.kind}:${node.id}`, node);
      node.children.forEach(walk);
    };
    run.tree.forEach(walk);
    return [...chosen.values()];
  }
  // A project's or library's documents travel with it; a list is sent only when some are unticked.
  const selectionOf = (nodes) => nodes.filter((node) => node.kind !== "documents").map((node) => {
    const docs = Array.isArray(node.children) ? node.children.filter((child) => child.kind === "documents") : [];
    const pick = { kind: node.kind, id: node.id };
    if (docs.some(doc => !doc.ticked)) pick.documents = docs.filter(doc => doc.ticked).map(doc => doc.id);
    return pick;
  });

  // A card with its tick box in the action column; a card that opens has the chevron as its last child (D14).
  function card(identity, box, { depth = 0, chevron = false } = {}) {
    const { heading, actions } = buildLineItemCard(createRightPaneElement, identity, { layout: "tree", depth });
    actions.append(box);
    if (chevron) heading.append(buildDropdownChevron());
    return heading;
  }
  // All threads' Export: a number box that ticks exactly that many of the newest chats (O29).
  function latestCard() {
    const [before, after = ""] = text("backup.latest").split("<n>");
    const field = createRightPaneField("", "number");
    field.min = "0"; field.step = "1"; field.value = String(run.latest);
    field.setAttribute("aria-label", text("backup.latest", { n: "" }).trim());
    field.addEventListener("input", () => {
      run.latest = Math.max(0, Math.floor(Number(field.value)) || 0);
      run.tree.forEach((node, index) => { node.ticked = index < run.latest; });
      run.reflect();
    });
    const identity = identityOf("", "");
    identity.firstChild.append(before, field, after);
    return card(identity, document.createElement("span"));
  }
  function render() {
    const list = buildList({ className: "mira-list--tree local-ui-backup-list" });
    const pairs = [];
    const all = buildChoice({ attributes: { "aria-label": text("backup.selectAll") } });
    if (run.tree.flatMap(leaves).length > 1) list.append(card(identityOf(text("backup.selectAll"), text("backup.everything")), all));
    if (run.latest !== undefined) list.append(latestCard());
    const held = (owner) => leaves(owner).some((leaf) => (!owner.ownLeaf || leaf !== owner) && leaf.ticked);
    const reflect = () => {
      for (const { node, box } of pairs) if (node.owner) {
        box.disabled = !held(node.owner);
        if (box.disabled) node.ticked = false;
      }
      for (const { node, box } of pairs) { const set = leaves(node), count = set.filter((leaf) => leaf.ticked).length; box.checked = count === set.length; box.indeterminate = count > 0 && count < set.length; }
      const every = run.tree.flatMap(leaves).filter(leaf => !leaf.owner || held(leaf.owner)), on = every.filter((leaf) => leaf.ticked).length;
      reflectBulkChoice(all, on, every.length, {preserveLabel:true});
      const size = ticked().reduce((sum, node) => sum + node.bytes, 0);
      if (size > LIMIT) say(text("backup.tooLarge"), true); else say(text("backup.size", { size: formatSize(size) }));
      run.saveButton.disabled = size > LIMIT || !on;
    };
    run.reflect = reflect;
    all.addEventListener("change", () => {
      toggleBulkRows(run.tree.flatMap(leaves), leaf => leaf.ticked, (leaf, value) => { leaf.ticked = value; });
      reflect();
    });
    const draw = (node, depth) => {
      const box = buildChoice({ attributes: { "aria-label": node.label, ...(node.children?.length ? {} : { "data-backup-item": "true" }) } });
      pairs.push({ node, box });
      box.addEventListener("change", () => { for (const leaf of leaves(node)) leaf.ticked = box.checked; reflect(); });
      if (!node.children?.length) return card(identityOf(node.label, node.meta), box, { depth });
      const details = document.createElement("details"), summary = document.createElement("summary");
      details.className = "local-ui-backup-kind"; summary.className = "mira-heading--disclosure local-ui-backup-summary";
      summary.append(card(identityOf(node.label, node.meta), box, { depth, chevron: true }));
      // The tick box inside the summary must not open or close it.
      box.addEventListener("click", (event) => event.stopPropagation());
      const children = buildList({ className: "mira-list--tree mira-list--tree-children" });
      children.append(...node.children.map((child) => draw(child, depth + 1)));
      details.append(summary, children);
      return details;
    };
    list.append(...run.tree.map((node) => draw(node, 0)));
    holder.replaceChildren(list);
    reflect();
  }

  // A job for the ticked items, this browser's chats and settings in batches, then the archive and the save chooser.
  async function start() {
    if (!run || run.saveButton.disabled) return;
    const state = run, chosen = ticked(), signal = state.controller.signal;
    const resume = () => {
      for (const box of holder.querySelectorAll("input")) box.disabled = false;
      state.reflect();
    };
    const total = chosen.reduce((sum, item) => sum + item.bytes, 0);
    const progress = (bytes) => state === run && say(text("backup.progress", { n: [formatSize(bytes), formatSize(total)] }));
    run.saveButton.disabled = true;
    for (const box of holder.querySelectorAll("input")) box.disabled = true;
    try {
      const chats = chosen.filter(item => item.kind === "chats");
      const selected = id => chosen.some(item => item.kind === "chatSettings" && item.id === id);
      const settings = selected("chatInterface") ? settingsExport() : undefined;
      const prefs = selected("interface") ? interfacePreferences() : undefined;
      if (settings === null) throw new Error("MIRA_BACKUP_INPUT");
      // Start both owners on Save. Settle both so a failed browser capture
      // cannot strand a successful host job (including a concurrent Cancel).
      const [host, browser] = await Promise.allSettled([
        createSelection(selectionOf(chosen), state),
        chats.length ? store.captureSessions(chats.map(item => item.id), LIMIT, signal) : [],
      ]);
      if (host.status === "rejected") throw host.reason;
      const { jobId } = host.value;
      if (state !== run) { await call(`/${jobId}`, { method: "DELETE" }); return; }
      state.job = jobId;
      if (browser.status === "rejected") throw browser.reason;
      let sent = 0, batch = 0;
      const send = (body) => call(`/${jobId}/browser?batch=${batch}`, { method: "PUT", body, signal });
      const reports = await selectedReports(chosen,host.value.documentIds);
      if (settings || prefs || Object.keys(reports).length) {
        await send({ chats: [], settings: settings || undefined, interfacePreferences: prefs || undefined, reports:Object.keys(reports).length ? reports : undefined });
        batch += 1;
      }
      for (const item of browser.value) {
        signal.throwIfAborted();
        const record = { id: item.id, jsonl: await item.body.text() };
        sent += item.body.size;
        item.body = null;
        signal.throwIfAborted();
        await sendRecord(jobId, batch, item.id, record, send);
        progress(sent);
        batch += 1;
      }
      const fileName = text("backup.fileName", { date: longDate(Date.now()) });
      signal.throwIfAborted();
      const outcome = await save(jobId, fileName, (row) => progress(row.bytes), signal);
      if (state !== run) return;
      run.job = null;
      if (!outcome.savedAs) { resume(); return; }
      exported();
    } catch (error) {
      if (signal.aborted) return;
      if (run.job) { void call(`/${run.job}`, { method: "DELETE" }).catch(() => {}); run.job = null; }
      resume();
      say(text(error.code === "MIRA_BACKUP_CHANGED" ? "reason.damaged" : error.text ?? "reason.damaged"), true);
    }
  }

  // Only a saved file ends here: a compact pulsing notice that fades and closes itself after three seconds.
  function exported() {
    run = null;
    if (dialog.open) dialog.close();
    const element = createAppModal("local-ui-backup-done-dialog", { size: "compact" });
    const message = buildStatus({ className: "mira-pulse" });
    message.textContent = text("backup.exported");
    const current = { element, clear: showDialogConfirmation(element, message, () => { if (notice === current) endNotice(); }) };
    element.addEventListener("cancel", (event) => { event.preventDefault(); if (notice?.element === element) endNotice(); });
    document.body.append(element);
    element.showModal();
    notice = current;
  }

  // Back up everything: each kind over its items. A page's Export (O29): only that page's kind, each project over
  // its chats and documents, each portfolio over its projects, each library over its documents; All threads lists
  // chats newest first with the latest LATEST ticked.
  function treeOf(rows, page) {
    const items = (kind) => rows.find((row) => row.kind === kind)?.items ?? [];
    const chats = new Map(items("chats").map((chat) => [chat.id, chat]));
    const doc = (entry) => ({ kind: "documents", id: entry.id, label: entry.name, meta: formatSize(entry.bytes), bytes: entry.bytes, ticked: true });
    // An item's own size leaves out its documents, which are counted as they are ticked.
    const opened = (item, children) => Array.isArray(item.children) ? item
      : Object.assign(item, { bytes: item.bytes - (item.children?.documents ?? []).reduce((sum, entry) => sum + entry.bytes, 0), children });
    const persona = (item) => Object.assign(opened(item, (item.children?.documents ?? []).map(doc)), { ownLeaf: true });
    if (!page) {
      const owners = new Map(rows.flatMap(row => row.items.map(item => [row.kind + ":" + item.id, item])));
      return rows.map(row => {
        if (row.kind === "personas") return { group: true, kind: row.kind, id: row.kind, label: text(`backup.${row.kind}`), meta: kindMeta(row), children: row.items.map(persona) };
        if (row.kind !== "indices") return { group: true, kind: row.kind, id: row.kind, label: text(`backup.${row.kind}`), meta: kindMeta(row), children: row.items };
        const index = row.items[0];
        index.meta = formatSize(index.bytes);
        return opened(index, index.children.documents.map(entry => ({ ...doc(entry), meta: "", owner: owners.get(entry.id) })));
      });
    }
    const project = (item) => opened(item, [...(item.children?.chats ?? []).map((id) => chats.get(id)).filter(Boolean), ...(item.children?.documents ?? []).map(doc)]);
    const projects = new Map(items("projects").map((item) => [item.id, item]));
    if (page === "projects") return items("projects").map(project);
    if (page === "portfolios") return items("portfolios").map((item) => opened(item, (item.children?.projects ?? []).map((id) => projects.get(id)).filter(Boolean).map(project)));
    if (page === "sources") return items("sources").map((item) => opened(item, (item.children?.documents ?? []).map(doc)));
    if (page === "personas") return items("personas").map(persona);
    if (page === "chats") return items("chats").map((chat, index) => Object.assign(chat, { ticked: index < LATEST }));
    return items(page);
  }
  // `page` names the kind of a page's own Export (O29).
  async function open({ page } = {}) {
    endNotice();
    run = { controller: new AbortController(), job: null, kinds: [], tree: [], latest: page === "chats" ? LATEST : undefined };
    const state = run;
    say("");
    title.textContent = text("backup.title");
    holder.replaceChildren();
    run.saveButton = button(text("backup.save"), "primary", () => { void start(); });
    run.saveButton.disabled = true;
    footer.replaceChildren(button(text("backup.cancel"), "archiveCancel", close), run.saveButton);
    if (!dialog.isConnected) document.body.append(dialog);
    if (!dialog.open) dialog.showModal();
    try {
      const rows = await contents(page && [...new Set([page, "projects", "chats"])], state.controller.signal);
      if (state !== run) return;
      run.tree = treeOf(rows, page);
      run.kinds = page ? [{ kind: page, items: run.tree }] : rows;
      render();
    } catch (error) { if (state === run) say(text(error.text ?? "reason.damaged"), true); }
  }
  return Object.freeze({ open, close });
}
