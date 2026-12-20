import { reserveRowActions, prependBulkChoice } from "./control-list.js";
import { iconMarkup } from "./icons.js";
import { createThreadTabs } from "./thread-tabs.js";
import { buildDropdownChevron, buttonMarkup, dropdownItem, buildListRow, buildChoice } from "./style-central.js";

// Keep the stored conversation and prompt untouched. Only the display title
// of an automatically named thread is abbreviated.
const graphemes = new Intl.Segmenter(undefined, {granularity:"grapheme"});
const sentences = new Intl.Segmenter(undefined, {granularity:"sentence"});
// Same shape the vendor strips before it names a thread, so stored names compare equal.
const mentionLink = /\[([^\]\n]+?)\]\(file:\/\/(?:[^)\n]|\)(?![\s[]))+\)/g;
const negation = /(?<![\p{L}\p{N}])(?:not|no|never|none|nor|neither|nothing|nobody|nowhere|cannot|without|\p{L}+n['’]t)(?![\p{L}\p{N}])/iu;
const requestFrames = [
  /^(?:give|tell|show|send|get) me (?!about\b)/i,
  /^(?:discuss|explain|describe|explore|examine|consider|summari[sz]e) (?:the )?(?:concept|idea|notion|theory|principle|topic|question|statement|claim) (?:of|that|about|behind) /i,
  /^what(?:'s|’s| is| are) (?:the |a |an )?/i
];
function promptTitle(text) {
  // Extract the request rather than naming a chat after a greeting or the
  // instructions for formatting the answer. No extra inference or writes.
  text = text.replace(mentionLink, "$1");
  let subject = "";
  for (const {segment} of sentences.segment(text)) {
    const line = segment.trim().replace(/\s+/g, " ");
    if (!line) continue;
    subject ||= line;
    let request = line.replace(/^(?:#{1,6} |(?:topic|subject): |(?:hi|hello|hey)(?: there)?(?: @?\p{L}[\p{L}'’-]*)?[,!:] +|(?:@[\p{L}\p{N}_.-]+[,:]? +)+)/iu, "")
      .replace(/^(?:(?:could|would|can|will) you |i(?:'d|’d| would) like you to |i need you to )?(?:please )?(?:help me (?:to )?)?/i, "");
    if (!request || /^(?:(?:hi|hello|hey|good (?:morning|afternoon|evening))(?: there)?(?: @?\p{L}[\p{L}'’-]*)?|(?:i need )?(?:some )?help|i have a question|thanks?)[.!?:]*$/iu.test(request)) continue;
    for (const frame of requestFrames) {
      const rest = request.replace(frame, "");
      if (rest.split(" ").length >= 3) request = rest;
    }
    subject = request === line ? line : request.replace(/^\p{Ll}/u, c => c.toUpperCase());
    break;
  }
  if (subject.length <= 48 && subject.split(" ").length <= 8) return subject;
  // Retain the topic and drop supporting clauses, but never a clause that carries a negation.
  const cut = subject.search(/[,;] | (?:so (?:that|i)|in order to|across|including|using|without|based on|and then) /i);
  const head = cut > 0 && !negation.test(subject.slice(cut)) ? subject.slice(0, cut) : subject;
  const phrase = head.split(" ").length >= 3 ? head : subject;
  const words = phrase.split(" ");
  let count = 8, limit = 48;
  const hidden = words.findIndex((word, index) => index >= count && negation.test(word));
  if (hidden >= 0) { count = hidden + 3; limit = 80; }
  const short = clipTitle(words.slice(0, count).join(" "), limit);
  return short.replace(/(?: (?:a|an|the|and|or|to|of|in|with|for|from|on|at|by|my|our|your))+$/i, "");
}

function clipTitle(topic, limit = 80) {
  if (topic.length <= limit) return topic;
  let end = 0, boundary = 0;
  for (const {segment,index} of graphemes.segment(topic)) {
    if (/^\s/u.test(segment)) boundary = index;
    if (index + segment.length > limit) break;
    end = index + segment.length;
  }
  return topic.slice(0, boundary || end);
}

// Generic conversation, tab and IndexedDB-thread state. Rendering and all
// cross-domain actions are supplied by main, the composition root.
export function createThreads({ storageKey, initialTabs = {} }) {
  let tabs = initialTabs && typeof initialTabs === "object" ? initialTabs : {};
  let renderedTabSignature = "";
  const closedTabs = new Set();
  let metadataLoading = false;
  let metadataLoaded = false;
  const firstPrompts = new Map();
  const mirroredTitles = new Map();
  const importedNames = new Map();
  const foreignThreads = new Set();
  const savedThreads = new Set();
  const hasConversation = id => firstPrompts.has(id) || savedThreads.has(id);
  const rememberPrompt = (id, content, name) => {
    const text = (Array.isArray(content) ? content.filter(part => part?.type === "text").map(part => part.text).join("\n")
      : typeof content === "string" ? content : "").replace(mentionLink, "$1").trim();
    const firstLine = text.split(/[\r\n]/, 1)[0].replace(/\s+/g, " ");
    firstPrompts.set(id, promptTitle(text));
    mirroredTitles.delete(id);
    const title = String(name || "").trim().replace(/\s+/g, " ");
    if (title && (title === firstLine || title === text.replace(/\s+/g, " "))) mirroredTitles.set(id, title);
  };
  let metadataWaiters = [];
  let activeConversationId = "";

  const tabRecords = (projectId) => (Array.isArray(tabs[projectId]) ? tabs[projectId] : [])
    .filter((record) => record && typeof record.id === "string")
    .map((record) => ({ id: record.id, title: String(record.title || "Chat") }));
  const openProjects = () => Object.keys(tabs).filter(project => tabRecords(project).length);
  // A vendor title can be the entire prompt. Keep the localStorage fallback
  // bounded on every save path; live rows and IndexedDB supply full names.
  const saveTabs = () => localStorage.setItem(storageKey, JSON.stringify(tabs,
    (key, value) => key === "title" && typeof value === "string" ? clipTitle(value) : value));
  const setTabRecords = (projectId, records, { save = true } = {}) => { tabs[projectId] = records; if (save) saveTabs(); };
  const renderedSignature = () => renderedTabSignature;
  const setRenderedSignature = (value) => { renderedTabSignature = value; };
  const clearRenderedSignature = () => { renderedTabSignature = ""; };
  const wasClosed = (id) => closedTabs.has(id);
  const reopen = (id) => closedTabs.delete(id);
  const close = (id) => closedTabs.add(id);
  const explicitNames = new Map();
  const renameStoredRecord = (id, name) => explicitNames.set(id, name);
  const timestampName = /^Chat \p{Nd}{1,4}[./-]\p{Nd}{1,2}[./-]\p{Nd}{1,4},?\s+\p{Nd}{1,2}:\p{Nd}{2}(?::\p{Nd}{2})?(?:\s*[AP]M)?$/iu;
  const displayName = (id, name, fallback = name) => explicitNames.get(id) || importedNames.get(id) ||
    (timestampName.test(name) || mirroredTitles.has(id) && mirroredTitles.get(id) === name?.trim().replace(/\s+/g, " ") ? firstPrompts.get(id) || fallback : name);
  const isMetadataLoading = () => metadataLoading;
  const isMetadataLoaded = () => metadataLoaded;
  const startMetadataLoad = () => { metadataLoading = true; };
  const finishMetadataLoad = (loaded) => { metadataLoading = false; metadataLoaded = loaded; for (const resolve of metadataWaiters.splice(0)) resolve(); };
  const waitForMetadataLoad = () => new Promise((resolve) => metadataWaiters.push(resolve));
  const activeId = () => activeConversationId;
  const setActiveId = (id) => { activeConversationId = id || ""; return activeConversationId; };
  const syncActiveIdFromRow = (row) => setActiveId(row?.dataset.conversationRow || "");
  const conversationTitle = (vendorDom, row, fallback) => vendorDom.conversationTitle(row, fallback);
  let catalogue = [], catalogueRead = 0, summaries = new Map();
  function activeBranch(record, messages) {
    const branch = [], visited = new Set();
    let cursor = String(record.currNode || record.currentNode || "");
    const id = String(record.id || record.uuid || record.conversationId || "");
    while (cursor && !visited.has(cursor)) {
      visited.add(cursor);
      const message = messages.get(cursor);
      if (!message || String(message.convId || message.conversationId || "") !== id) break;
      branch.push(message);
      cursor = String(message.parent || "");
    }
    return branch.reverse();
  }
  // Use the vendor convId index for single-thread reads and startup. Keep
  // only the first prompt and assistant presence for catalogue hydration.
  const readSnapshot = ({only, catalogueOnly = false} = {}) => new Promise(resolve => {
    const empty = () => resolve({unavailable:true,records:[],messagesByConversation:new Map()});
    const request = indexedDB.open("LlamaUi");
    request.onerror = empty;
    request.onsuccess = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains("conversations")) { database.close(); empty(); return; }
      const stores = database.objectStoreNames.contains("messages") ? ["conversations","messages"] : ["conversations"];
      const tx = database.transaction(stores,"readonly");
      const conversations = tx.objectStore("conversations");
      const rows = only && conversations.get ? conversations.get(only) : conversations.getAll();
      const store = stores.length === 2 ? tx.objectStore("messages") : null;
      const index = (only || catalogueOnly) && store?.indexNames?.contains("convId") ? store.index("convId") : null;
      const all = index ? null : store?.getAll();
      const messagesByConversation = new Map();
      const collect = (record, messages) => {
        const branch = activeBranch(record,messages);
        if (!catalogueOnly) return messagesByConversation.set(idOf(record),branch);
        const first = branch.find(item => item.role === "user");
        messagesByConversation.set(idOf(record), [
          ...(first ? [{role:"user",content:first.content}] : []),
          ...(branch.some(item => item.role === "assistant") ? [{role:"assistant"}] : [])
        ]);
      };
      const byId = items => new Map(items.map(item => [String(item.id),item]));
      const idOf = record => String(record.id || record.uuid || record.conversationId || "");
      const records = () => (Array.isArray(rows.result) ? rows.result : [rows.result]).filter(record => record && idOf(record));
      if (index) rows.onsuccess = () => {
        // Reopening Recent/All refreshes vendor dates and ids, not every transcript.
        const queue = records().filter(record => {
          const cached = catalogueOnly && summaries.get(idOf(record));
          if (!cached || !record.currNode || !record.lastModified ||
              cached.node !== record.currNode || cached.modified !== record.lastModified) return true;
          messagesByConversation.set(idOf(record),cached.summary);
          return false;
        });
        let position = 0;
        const readNext = () => {
          const record = queue[position++];
          if (!record) return;
          const id = idOf(record), query = index.getAll(id);
          query.onsuccess = () => {
            collect(record,byId(query.result));
            readNext();
          };
        };
        for (let i=0;i<4;i++) readNext();
      };
      tx.onabort = tx.onerror = () => { database.close(); empty(); };
      tx.oncomplete = () => {
        database.close();
        const result = records();
        if (!index) {
          const messages = byId(all?.result || []);
          for (const record of result) collect(record,messages);
        }
        resolve({ records:result, messagesByConversation });
      };
    };
  });
  const readConversationMessages = async (id) => {
    if (!id) return [];
    const snapshot = await readSnapshot({only:String(id)});
    return [...(snapshot.messagesByConversation.get(String(id || "")) || [])];
  };
  const readThreadSnapshot = ({ only, onLoaded, catalogueOnly } = {}) => {
    // A reader's single conversation must never replace the shared catalogue.
    if (only !== undefined) return only ? readSnapshot({only:String(only)}) : Promise.resolve(null);
    startMetadataLoad();
    const ticket = ++catalogueRead;
    return readSnapshot({catalogueOnly}).then(snapshot => {
      if (ticket !== catalogueRead) return snapshot;
      if (snapshot.unavailable) {
        finishMetadataLoad(true); // Retain the last catalogue. Do not loop on a failed store.
        return snapshot;
      }
      catalogue = snapshot.records;
      summaries = new Map();
      explicitNames.clear();
      importedNames.clear();
      foreignThreads.clear();
      mirroredTitles.clear();
      savedThreads.clear();
      firstPrompts.clear();
      for (const record of snapshot.records) {
        if (record.miraExplicitName === record.name && record.name) explicitNames.set(record.id, record.name);
        const id = String(record.id || record.uuid || record.conversationId || "");
        const name = String(record.name || record.title || "");
        if (record.miraImport?.app && record.miraImport.app !== "mira") foreignThreads.add(id);
        if (record.miraImport && name) importedNames.set(id, name);
        const messages = snapshot.messagesByConversation.get(id) || [];
        if (catalogueOnly)
          summaries.set(id, {node:record.currNode, modified:record.lastModified, summary:messages});
        const first = messages.find(message => message.role === "user");
        if (first) rememberPrompt(id, first.content, name);
        // A backup can restore an empty root with an import receipt but no turn.
        if (messages.some(message => message.role === "assistant")) savedThreads.add(id);
      }
      finishMetadataLoad(true);
      onLoaded?.(snapshot);
      return snapshot;
    }, error => { if (ticket === catalogueRead) finishMetadataLoad(false); throw error; });
  };
  const threadRecordDate = (record) => record.updatedAt || record.updated_at || record.lastModified || record.last_modified || record.createdAt || record.created_at || record.timestamp || "";
  const allRecords = ({ vendorDom, fallbackTitle, snapshot = catalogue }) => {
    const records = new Map();
    for (const record of snapshot) { const id = String(record?.id || record?.uuid || record?.conversationId || ""); if (id) records.set(id, { id, name: String(record.name || record.title || fallbackTitle), metadata: record }); }
    for (const row of vendorDom.conversationRows()) { const id = row.dataset.conversationRow; const existing = records.get(id); records.set(id, { id, name: conversationTitle(vendorDom, row, fallbackTitle), metadata: existing?.metadata || {} }); }
    return [...records.values()].map(record => ({ ...record, hasConversation: hasConversation(record.id), name: displayName(record.id, record.name) })).sort((left, right) => (new Date(threadRecordDate(right.metadata)).getTime() || 0) - (new Date(threadRecordDate(left.metadata)).getTime() || 0));
  };
  const reconcileStockRows = ({ vendorDom, threadProjectIds, projects, closeManagementPages, rememberChatTab, personas, refreshProjectOptions, renderChatTabs, ui, configureEllipsisTrigger, beginInlineRename, openThreadSettings, configureMenuSurface, earlyBridge, accessButton, activeConversationRow, configureThreadSections, aside, navigationButton, projectDialog, renderProjectThreads }) => {
    for (const row of vendorDom.conversationRows()) {
      reserveRowActions(row);
      row.removeAttribute("title");
      row.querySelector('[title]')?.removeAttribute("title");
      const memberships = threadProjectIds(row.dataset.conversationRow);
      const item = row.closest("li") || row;
      item.dataset.localUiProjects = memberships.join(" ");
      if (row.dataset.localUiPersonaClick !== "true") {
        row.dataset.localUiPersonaClick = "true";
        row.addEventListener("click", () => {
          const requestedProjectId = projects.consumePendingConversationProjectId();
          const currentMemberships = threadProjectIds(row.dataset.conversationRow);
          const projectId = requestedProjectId && requestedProjectId !== "general" && currentMemberships.includes(requestedProjectId) ? requestedProjectId : "general";
          projects.setCurrentId(projectId);
          closeManagementPages();
          rememberChatTab(row, true);
          const assignment = personas.assignment(row.dataset.conversationRow, projects.currentId());
          const personaIds = assignment?.personaIds || (assignment?.personaId ? [assignment.personaId] : []);
          personas.setActiveIds(projects.currentId(), personaIds.filter((personaId) => personas.find(personaId)));
          refreshProjectOptions();
          setTimeout(() => { clearRenderedSignature(); renderChatTabs(); }, 0);
        });
      }
      const moreButton = row.querySelector("svg.lucide-ellipsis")?.closest("button");
      if (moreButton && moreButton.dataset.localUiRenameTarget !== "true") {
        moreButton.dataset.localUiRenameTarget = "true";
        configureEllipsisTrigger(moreButton);
      }
    }
    const currentRow = activeConversationRow();
    // Foreign histories have no previous HACCU turn projection for vendor Continue.
    document.documentElement.toggleAttribute("data-mira-foreign-thread", foreignThreads.has(currentRow?.dataset.conversationRow));
    if (currentRow && accessButton.dataset.thread !== currentRow.dataset.conversationRow) {
      earlyBridge?.setActiveConversationId(syncActiveIdFromRow(currentRow));
      accessButton.dataset.thread = currentRow.dataset.conversationRow;
    } else if (!currentRow) {
      syncActiveIdFromRow(null);
      earlyBridge?.setActiveConversationId("");
      accessButton.removeAttribute("data-thread");
    }
    if (aside && !navigationButton) configureThreadSections(aside);
    if (!projectDialog.hidden) renderProjectThreads(projects.currentId());
    // Read the vendor's open menu relationship for both pointer and keyboard activation.
    for (const trigger of document.querySelectorAll('[data-local-ui-rename-target="true"][aria-expanded="true"][aria-controls]')) {
      // The pinned vendor omits the popup id on its compact search surface.
      const menu = document.getElementById(trigger.getAttribute("aria-controls"))
        || document.querySelector('[data-slot="dropdown-menu-content"][data-state="open"]:has(svg.lucide-pencil)');
      const row = trigger.closest("button[data-conversation-row]");
      if (!row || !menu || menu.dataset.localUiThreadActions === "true") continue;
      const menuItem = menu.querySelector("svg.lucide-pencil")?.closest('[role="menuitem"]');
      if (!menuItem) continue;
      const textWalker = document.createTreeWalker(menuItem, NodeFilter.SHOW_TEXT);
      let textNode;
      while ((textNode = textWalker.nextNode())) {
        if (textNode.textContent.trim() === "Edit") { textNode.textContent = textNode.textContent.replace("Edit", ui("threads.renameAction")); break; }
      }
      const dismiss = () => menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
      menuItem.addEventListener("click", event => {
        event.preventDefault();
        event.stopImmediatePropagation();
        dismiss();
        beginInlineRename(row);
      }, true);
      menu.dataset.localUiThreadActions = "true";
      menu.classList.add("mira-menu--text-only", "local-ui-thread-actions-menu");
      const addAction = (text, callback) => {
        const action = dropdownItem(text, {variant:"action"});
        action.className = menuItem.className;
        action.addEventListener("click", (event) => { event.preventDefault(); event.stopPropagation(); dismiss(); callback(row); });
        menu.append(action);
      };
      addAction(ui("threads.addToProject"), (row) => openThreadSettings(row));
      addAction(ui("threads.settings"), (row) => openThreadSettings(row));
      configureMenuSurface(menu);
    }
  };

  function bindMountedRows({onConversationChange, onDraft, refreshDeletion, ...rowControls}) {
    return (aside, navigationButton) => {
      const previous = activeId();
      const current = syncActiveIdFromRow(rowControls.activeConversationRow());
      if (previous !== current) onConversationChange();
      if (!current) onDraft();
      rowControls.earlyBridge?.setActiveConversationId(current);
      refreshDeletion();
      reconcileStockRows({...rowControls, aside, navigationButton});
      return current;
    };
  }
  return Object.freeze({
    tabRecords, openProjects, saveTabs, setTabRecords,
    renderedSignature, setRenderedSignature, clearRenderedSignature,
    wasClosed, reopen, close,
    renameStoredRecord, readConversationMessages,
    isMetadataLoading, isMetadataLoaded, startMetadataLoad, finishMetadataLoad, waitForMetadataLoad,
    activeId, setActiveId, syncActiveIdFromRow,
    firstPrompts, rememberPrompt, hasConversation, displayName, conversationTitle, readThreadSnapshot, threadRecordDate, allRecords, reconcileStockRows, bindMountedRows
  });
}

export { createThreadTabs };

export function createThreadSidebar({ projectActions, openReport, allRecords, threadRecordDate, activeConversationRow, openConversationId, requestThreadDeletion, beginStoredRename, openSettings, createSidebarSuboption, showThreadsOverview, sidebarMain, ui, uiHtml, state, readThreadSnapshot }) {
  let sidebarThreadSection = null;
  const threadSidebarSuboption = (record, activeId) => createSidebarSuboption({
    name: record.name,
    onOpen: () => openConversationId(record.id, "general"),
    actions: [
      { label: ui("common.rename"), run: (row) => beginStoredRename(row, record) },
      { label: ui("threads.addToProject"), children: () => projectActions(record.id) },
      { label: "Report builder…", run: () => openReport(record.id) },
      { label: ui("threads.settings"), run: () => openSettings(record.id, record.name) },
      { label: ui("common.delete"), run: () => requestThreadDeletion(record.id) }
    ],
    current: activeId === record.id,
    threadId: record.id
  });
  const resumed = new Map(), running = new Set();
  const syncRunning = (ids = []) => {
    const store = globalThis.__miraReplyHistory;
    for (const id of ids) {
      const busy = Boolean(store?.busy?.(id));
      if (busy && !running.has(id)) { running.add(id); resumed.delete(id); resumed.set(id, Date.now());
        if (resumed.size > 10) resumed.delete(resumed.keys().next().value); }
      else if (!busy) running.delete(id);
    }
    for (const row of document.querySelectorAll("[data-local-ui-thread-id]")) row.querySelector(".mira-nav-row__label")?.classList.toggle("mira-nav-row--running", running.has(row.dataset.localUiThreadId));
  };
  const renderAllThreadSidebar = (snapshot) => {
    const recentList = document.querySelector(".local-ui-recent-thread-list");
    if (!recentList) return;
    const effectiveTime = (record) => Math.max(new Date(threadRecordDate(record.metadata)).getTime() || 0, resumed.get(record.id) || 0);
    const records = allRecords(snapshot).filter(record => record.hasConversation);
    syncRunning([...running, globalThis.__miraReplyHistory?.active?.()?.id].filter(Boolean));
    records.sort((left, right) => effectiveTime(right) - effectiveTime(left));
    const activeId = activeConversationRow()?.dataset.conversationRow || "";
    const signature = JSON.stringify({ activeId, records: records.slice(0,20).map((record) => [record.id, record.name, effectiveTime(record)]) });
    if (recentList.dataset.signature === signature) return;
    recentList.dataset.signature = signature;
    recentList.replaceChildren(...records.slice(0, 10).map(record => threadSidebarSuboption(record,activeId)));
    if (!records.length) {
      const emptyRecent = document.createElement("p"); emptyRecent.className = "mira-status__help mira-status__help--navigation local-ui-info-text"; emptyRecent.textContent = ui("project.noThreadsAnywhere");
      recentList.append(emptyRecent);
    }
    syncRunning();
  };
  const configureThreadSections = (aside) => {
    if (!sidebarThreadSection) {
      sidebarThreadSection = document.createElement("section");
      sidebarThreadSection.className = "mira-nav-section";
      sidebarThreadSection.innerHTML = `<div class="local-ui-sidebar-item mira-nav-row--split local-ui-collection-nav mira-nav-row--primary local-ui-sidebar-primary-row">${buttonMarkup(`${iconMarkup("recent", {className:"mira-icon--category local-ui-collection-category-icon"})}${buildDropdownChevron().outerHTML}`, {className:"mira-button--expand local-ui-collection-toggle-button local-ui-recent-toggle", attributes:{"aria-label":ui("navigation.recentThreads"), "data-local-ui-tooltip":ui("navigation.recentThreads"), "data-open-label":ui("navigation.recentThreads"), "data-expandable":"true","aria-expanded":"true"}})}${buttonMarkup(`<span class="mira-nav-row__caption">${uiHtml("navigation.recentThreads")}</span>`, {className:"mira-nav-row__link local-ui-sidebar-link local-ui-recent-threads"})}</div><div class="mira-list--recent local-ui-recent-thread-list mira-nav-section__children local-ui-sidebar-children"></div><section class="mira-nav-section--spaced local-ui-all-threads"><div class="local-ui-sidebar-item mira-nav-row--split local-ui-collection-nav mira-nav-row--primary local-ui-sidebar-primary-row">${buttonMarkup(`${iconMarkup("threads", {className:"mira-icon--category local-ui-collection-category-icon"})}`, {className:"mira-button--expand local-ui-collection-toggle-button local-ui-all-threads-toggle-button", attributes:{"aria-label":ui("navigation.openAllThreads"), "data-local-ui-tooltip":ui("navigation.openAllThreads"), "data-open-label":ui("navigation.openAllThreads"), "data-expandable":"false"}})}${buttonMarkup(`<span class="mira-nav-row__caption">${uiHtml("navigation.allThreads")}</span>`, {className:"mira-nav-row__link local-ui-sidebar-link local-ui-threads-page-link"})}</div></section>`;
      const recentButton = sidebarThreadSection.querySelector(".local-ui-recent-threads");
      const toggle = sidebarThreadSection.querySelector(".local-ui-recent-toggle");
      const recentList = sidebarThreadSection.querySelector(".local-ui-recent-thread-list");
      recentButton.addEventListener("click", () => showThreadsOverview(recentButton));
      toggle.addEventListener("click", () => {
        if (toggle.closest("aside")?.dataset.localUiExpanded === "false") return showThreadsOverview(recentButton);
        recentList.hidden = !recentList.hidden;
        toggle.setAttribute("aria-expanded",String(!recentList.hidden));
      });
      const allSection = sidebarThreadSection.querySelector(".local-ui-all-threads");
      const allToggle = allSection.querySelector(".local-ui-all-threads-toggle-button");
      allToggle.addEventListener("click", () => showThreadsOverview(allSection.querySelector(".local-ui-threads-page-link")));
      allSection.querySelector(".local-ui-threads-page-link").addEventListener("click", (event) => showThreadsOverview(event.currentTarget));
    }
    if (sidebarThreadSection.parentElement !== sidebarMain) sidebarMain.append(sidebarThreadSection);
    for (const heading of [...aside.querySelectorAll("div")].filter((element) => element.children.length === 0 && element.textContent.trim() === "Recent conversations")) heading.parentElement?.classList.add("local-ui-stock-sidebar-primary-source");
    renderAllThreadSidebar();
    if (!state.isMetadataLoaded() && !state.isMetadataLoading()) void readThreadSnapshot({catalogueOnly:true});
  };
  return Object.freeze({ threadSidebarSuboption, renderAllThreadSidebar, configureThreadSections });
}

export function createThreadSettings({ threadSettingsPage, ui, api, projects, threadProjectIds, userProjects, showManagementPage, renderProjectThreads, renderSidebarManagers, openConversationId, activeConversationRow, chatMessageElements, openExportFormat, enterSelectionMode, showAppMessage }) {
  const openThreadExportById = async (id, action = "menu") => {
    const memberships = threadProjectIds(id);
    openConversationId(id, memberships.includes(projects.currentId()) ? projects.currentId() : "general");
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (activeConversationRow()?.dataset.conversationRow === id && chatMessageElements().length) {
        if (action === "thread") await openExportFormat(false);
        else enterSelectionMode();
        return;
      }
    }
    await showAppMessage(ui("threads.cannotOpenExport"));
  };
  const openThreadExport = (row, action = "menu") => openThreadExportById(row.dataset.conversationRow, action);
  const openThreadSettingsById = (id, title) => {
    threadSettingsPage.dataset.conversationId = id;
    threadSettingsPage.querySelector(".local-ui-thread-settings-title").textContent = title;
    threadSettingsPage.querySelector(".local-ui-thread-settings-error").textContent = "";
    const selected = new Set(threadProjectIds(id));
    const list = threadSettingsPage.querySelector(".local-ui-thread-settings-projects>div");
    list.replaceChildren(...userProjects().map((project) => {
      const label = buildListRow("projectChoice"); const input = buildChoice({flush:true}); input.value = project.id; input.checked = selected.has(project.id);
      const name = document.createElement("span");
      name.className = "mira-row__title";
      name.textContent = project.name;
      label.append(name, input); return label;
    }));
    prependBulkChoice(list);
    showManagementPage(threadSettingsPage);
  };
  const openThreadSettings = (row, titleFor) => openThreadSettingsById(row.dataset.conversationRow, titleFor(row));
  threadSettingsPage.querySelector(".local-ui-thread-settings-save").addEventListener("click", async () => {
    const id = threadSettingsPage.dataset.conversationId;
    const save = threadSettingsPage.querySelector(".local-ui-thread-settings-save");
    const error = threadSettingsPage.querySelector(".local-ui-thread-settings-error");
    save.disabled = true; error.textContent = "";
    try {
      const projectIds = [...threadSettingsPage.querySelectorAll('.local-ui-thread-settings-projects label input:checked')].map((input) => input.value);
      const result = await api(`/_runtime/chats/${encodeURIComponent(id)}/projects`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ projectIds }) });
      projects.recordSubmissionMembership(id, result.projectIds);
      renderProjectThreads(projects.currentId());
      renderSidebarManagers();
    } catch (caught) { error.textContent = caught.message; }
    finally { save.disabled = false; }
  });
  for (const button of threadSettingsPage.querySelectorAll("[data-thread-export]")) button.addEventListener("click", () => {
    void openThreadExportById(threadSettingsPage.dataset.conversationId, button.dataset.threadExport);
  });
  return Object.freeze({ openThreadExportById, openThreadExport, openThreadSettingsById, openThreadSettings });
}

export function createThreadStoredRename({ persistConversationName, renameStoredRecord, renderSidebar, renderOverview, isOverviewVisible, displayTitle, spellCheckEnabled, showAppMessage }) {
  const beginStoredThreadRename = (item, record) => {
    const label = item?.querySelector(".local-ui-sidebar-suboption-label,.local-ui-project-card-open strong,.local-ui-thread-overview-title");
    if (!label || label.isContentEditable) return;
    const original = record.name;
    const renderTitle = (value) => label.matches(".local-ui-sidebar-suboption-label") ? displayTitle(value, label) : value;
    label.textContent = original;
    label.contentEditable = "plaintext-only";
    label.spellcheck = spellCheckEnabled();
    label.focus();
    const selection = getSelection(); const range = document.createRange(); range.selectNodeContents(label); selection.removeAllRanges(); selection.addRange(range);
    let finished = false;
    const finish = async (save) => {
      if (finished) return;
      finished = true;
      const next = label.textContent.replace(/\s+/g, " ").trim().slice(0, 200);
      label.removeAttribute("contenteditable");
      if (!save || !next || next === original) { label.textContent = renderTitle(original); return; }
      try {
        await persistConversationName(record.id, next);
        renameStoredRecord(record.id, next, record.metadata || {});
        renderSidebar();
        if (isOverviewVisible()) renderOverview();
      } catch (error) { label.textContent = renderTitle(original); await showAppMessage(error.message); }
    };
    label.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Enter") { event.preventDefault(); void finish(true); }
      else if (event.key === "Escape") { event.preventDefault(); void finish(false); }
    });
    label.addEventListener("blur", () => void finish(false), { once: true });
  };
  return Object.freeze({ beginStoredThreadRename });
}

export {createThreadSettingsSurface} from "./thread-settings-view.js";

export function mountThreadNavigation({
  state, vendorDom, projects, chatTabs, ui, uiHtml, prepareNewThread, closeManagementPages, threadInProject,
  spellCheckEnabled, showAppMessage, clearDraftLease, recordRename, renderSidebar, renderOverview, isOverviewVisible, displayTitle
}) {
  const tabs = createThreadTabs({
    state, vendorDom, projects, chatTabs, ui, uiHtml, prepareNewThread, closeManagementPages,
    threadInProject, spellCheckEnabled, showAppMessage
  });
  const {beginStoredThreadRename} = createThreadStoredRename({
    async persistConversationName(id, name) {
      await tabs.persistConversationName(id, name);
      recordRename(id, name);
    },
    renameStoredRecord:state.renameStoredRecord, renderSidebar, renderOverview,
    isOverviewVisible, displayTitle, spellCheckEnabled, showAppMessage
  });
  return {
    activeConversationRow:tabs.activeConversationRow, rememberChatTab:tabs.rememberChatTab, renderChatTabs:tabs.renderChatTabs,
    titleFor:tabs.titleFor, beginInlineRename:tabs.beginInlineRename, beginStoredThreadRename,
    openConversationId(id, projectId = "general") {
      if (id && id !== state.activeId()) clearDraftLease();
      return tabs.openConversationId(id, projectId);
    }
  };
}

// The first read can finish before the pages exist. Subsequent reads use the
// same record source and refresh only views mounted by this app instance.
export function mountThreadRecords({state, vendorDom, ui}) {
  let refreshViews;
  const fallbackTitle = () => ui("threads.chat");
  return {
    conversationTitle: row => state.conversationTitle(vendorDom, row, fallbackTitle()),
    allThreadRecords: snapshot => state.allRecords({vendorDom, fallbackTitle:fallbackTitle(), snapshot}),
    readThreadSnapshot: ({only, catalogueOnly = false} = {}) => state.readThreadSnapshot({only,catalogueOnly,onLoaded: snapshot => refreshViews?.(snapshot.records)}),
    bindViews({threadsOverviewPage, projectDialog, projectCreateForm, renderThreadsOverview,
      renderProjectCreateChoices, renderAllThreadSidebar, reconcileUi}) {
      refreshViews = records => {
        if (!threadsOverviewPage.hidden) renderThreadsOverview(records);
        if (!projectDialog.hidden && !projectCreateForm.hidden) renderProjectCreateChoices();
        renderAllThreadSidebar(records);
        requestAnimationFrame(reconcileUi);
      };
    }
  };
}
