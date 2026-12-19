import { annotateHeading } from "./annotation-hosts.js";
import { followRoute } from "./page-history.js";
import { buildTab } from "./control-tab.js";
import { openEmptyThread } from "./vendor-dom.js";
import { buttonMarkup, buildAddRoundel, buildHistoryArrow } from "./style-central.js";

// Browser presentation for generic conversations. Dependencies deliberately use
// queries/callbacks from main rather than importing stateful peer controllers.
export function createThreadTabs({ state, vendorDom, projects, chatTabs, ui, uiHtml, prepareNewThread, closeManagementPages, threadInProject, spellCheckEnabled, showAppMessage }) {
  const drafts = new Map();
  const rootDraft = "__draft__";
  const lastKey = "mira-last-open-chat";
  let restore = !location.search && ["", "#", "#/"].includes(location.hash);
  document.addEventListener("input", event => {
    if (!event.target.matches?.("form.conversation-chat-form textarea")) return;
    const id = location.hash.match(/^#\/chat\/([^/]+)$/)?.[1] || activeConversationRow()?.dataset.conversationRow || rootDraft;
    const text = event.target.value.trim();
    if (text) drafts.set(id, text);
    else drafts.delete(id);
    renderChatTabs();
  });
  const titleFor = (row) => state.conversationTitle(vendorDom, row, ui("threads.chat"));
  const activeConversationRow = () => vendorDom.activeConversationRow();
  const tabRecords = (projectId = projects.currentId()) => state.tabRecords(projectId).map((record) => ({ ...record, title: record.title || ui("threads.chat") }));
  const openConversationRow = (row, projectId = "general") => {
    if (!row) return;
    projects.setPendingConversationProjectId(projectId);
    row.click();
  };
  const openConversationId = (id, projectId = "general") => {
    const row = vendorDom.conversationRow(id);
    if (row) { openConversationRow(row, projectId); return; }
    projects.setPendingConversationProjectId(null);
    projects.setCurrentId(projectId);
    closeManagementPages();
    followRoute(`#/chat/${encodeURIComponent(id)}`);
  };
  const rememberChatTab = (row, deliberate = false) => {
    const id = row?.dataset.conversationRow;
    const projectId = projects.currentId();
    if (!id || (projectId !== "general" && !threadInProject(id, projectId))) return;
    if (deliberate) state.reopen(id);
    else if (state.wasClosed(id)) return;
    const records = tabRecords();
    const title = titleFor(row);
    const existing = records.find((record) => record.id === id);
    if (existing?.title === title) return;
    if (existing) existing.title = title;
    else records.push({ id, title });
    state.setTabRecords(projectId, records);
  };
  const openRecords = () => state.openProjects().flatMap(project => tabRecords(project).map(record => ({...record, project})));
  const lastSavedOpen = () => {
    const last = localStorage.getItem(lastKey);
    const used = openRecords().filter(record => state.hasConversation(record.id));
    return used.find(record => record.id === last) || used.at(-1);
  };
  document.addEventListener("mira-home-thread", event => {
    const id = event.detail?.split("/")[2] || rootDraft;
    if (!state.isMetadataLoaded() || state.hasConversation(id) || drafts.has(id) || document.querySelector("form.conversation-chat-form textarea")?.value) return;
    const previous = lastSavedOpen();
    if (!previous) return;
    event.preventDefault();
    openConversationId(previous.id, previous.project);
  });
  let lastBubble, lastTitle;
  let railObserver;
  const renderChatTabs = () => {
    const rowsById = new Map(vendorDom.conversationRows().map((row) => [row.dataset.conversationRow, row]));
    // The stock chat store switches
    // before the sidebar paints its active row when opening an empty thread.
    const stock = globalThis.__miraReplyHistory?.active();
    const stockId = stock?.id;
    const activeId = stockId && location.hash === "#/chat/" + stockId
      ? stockId : activeConversationRow()?.dataset.conversationRow || "";
    const activeRow = rowsById.get(activeId);
    const projectId = projects.currentId();
    const firstMessage = document.querySelector(".chat-message-user .chat-message-user-bubble");
    // During a switch the outgoing bubble can outlive the route change.
    // It must not turn the incoming empty draft into a saved thread.
    if (activeId && stockId === activeId && stock.currNode && firstMessage && location.hash.endsWith("/" + activeId)) {
      if (!state.firstPrompts.has(activeId) && drafts.get(rootDraft) === firstMessage.textContent.trim()) drafts.delete(rootDraft);
      // The vendor publishes the title separately from the first bubble,
      // including on edit. Reconcile either order without rewriting storage.
      const title = activeRow && titleFor(activeRow);
      const content = firstMessage.textContent;
      if (!state.firstPrompts.has(activeId) || lastTitle !== title || lastBubble !== content) {
        state.rememberPrompt(activeId, content, title);
        lastTitle = title;
        lastBubble = content;
      }
      drafts.delete(activeId);
    }
    if (restore && state.isMetadataLoaded()) {
      restore = false;
      if (!activeId && !location.search && ["", "#", "#/"].includes(location.hash)) {
        const previous = lastSavedOpen();
        if (previous) { openConversationId(previous.id, previous.project); return; }
        if (openRecords().length) { location.replace("?q=#/"); return; }
      }
    }
    const used = state.hasConversation(activeId);
    if (activeRow && (used || drafts.has(activeId))) {
      rememberChatTab(activeRow);
      if (used && !state.wasClosed(activeId) && localStorage.getItem(lastKey) !== activeId) localStorage.setItem(lastKey, activeId);
    }
    const records = tabRecords().filter(record => !state.isMetadataLoaded() ||
      state.hasConversation(record.id) || drafts.has(record.id)).map(record => {
      const title = rowsById.has(record.id) ? titleFor(rowsById.get(record.id)) : record.title;
      // Composer text belongs to the draft, never the conversation title.
      const unsent = drafts.has(record.id) && !state.hasConversation(record.id);
      return { ...record, title: unsent ? ui("navigation.newChat") : state.displayName(record.id, title, ui("navigation.newChat")) };
    });
    if (activeId && !records.some(record => record.id === activeId))
      records.push({id:activeId, title:ui("navigation.newChat")});
    if (drafts.has(rootDraft) || (!activeId && !records.length))
      records.push({id:rootDraft, title:ui("navigation.newChat"), draft:true});
    const effectiveActiveId = activeId || rootDraft;
    const showPlus = used || drafts.has(effectiveActiveId) || (!activeId && records.some(record => !record.draft));
    const signature = JSON.stringify({ project: projectId, activeId: effectiveActiveId, records, showPlus });
    if (signature === state.renderedSignature()) return;
    state.setRenderedSignature(signature);
    chatTabs.hidden = false;
    const themeSwitch = chatTabs.querySelector("[data-pane-toggle]");
    const rail = document.createElement("div");
    rail.className = "mira-tabs__rail";
    rail.addEventListener("wheel", event => {
      if (!event.deltaY || event.deltaX || event.ctrlKey || rail.scrollWidth <= rail.clientWidth) return;
      event.preventDefault();
      rail.scrollLeft += event.deltaY;
    },{passive:false});
    railObserver?.disconnect();
    chatTabs.replaceChildren(rail);
    for (const [index, record] of records.entries()) {
      const tab = buildTab({kind:"thread", active:record.id === effectiveActiveId});
      tab.classList.add("local-ui-chat-tab");
      tab.innerHTML = `${buttonMarkup("", {variant:"tabTitle"})}${record.draft ? "" : `${buttonMarkup("×", {variant:"closeTab", attributes:{"aria-label":ui("threads.closeTab")}})}`}`;
      if (record.draft) tab.style.gridTemplateColumns = "minmax(0,1fr)";
      const titleButton = tab.querySelector(".local-ui-chat-tab-title");
      titleButton.setAttribute("aria-label", record.title);
      titleButton.dataset.localUiItemTooltip = "true";
      titleButton.title = record.title;
      titleButton.addEventListener("click", () => {
        if (record.draft) { if (record.id !== effectiveActiveId) followRoute("#/"); }
        else openConversationId(record.id, projects.currentId());
      });
      tab.querySelector(".local-ui-chat-tab-close")?.addEventListener("click", () => {
        const nextRecords = records.filter(item => !item.draft && item.id !== record.id);
        drafts.delete(record.id);
        state.close(record.id);
        // Persist stored metadata, not temporary captions such as New Thread.
        state.setTabRecords(projectId, tabRecords(projectId).filter(item => item.id !== record.id));
        state.clearRenderedSignature();
        if (record.id === effectiveActiveId) {
          const fallback = nextRecords[Math.min(index, nextRecords.length - 1)] || nextRecords.at(-1);
          if (fallback) openConversationId(fallback.id, projects.currentId());
          else void openEmptyThread();
        }
        renderChatTabs();
      });
      rail.append(tab);
    }
    // The stock router creates the thread for an empty query and sends no message.
    annotateHeading(chatTabs,"thread",used && activeId ? {id:activeId,name:records.find(r=>r.id===activeId)?.title} : null);
    if (themeSwitch) chatTabs.append(themeSwitch);
    const mountScroll = () => { railObserver = mountThreadScroll(rail, ui); };
    if (!showPlus) return mountScroll();
    const add = buildAddRoundel({label:ui("navigation.newChat"), href:"?q=#/"});
    add.classList.add("mira-button--tab-add");
    add.addEventListener("click", event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      prepareNewThread();
      void openEmptyThread();
    });
    chatTabs.insertBefore(add,chatTabs.querySelector(":scope > [data-heading-annotations],:scope > [data-pane-toggle]"));
    mountScroll();
  };
  document.addEventListener("mira-new-thread", renderChatTabs);
  const persistConversationName = (id, name) => new Promise((resolve, reject) => {
    const request = indexedDB.open("LlamaUi");
    request.onerror = () => reject(request.error || new Error(ui("errors.openChatStorage")));
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction("conversations", "readwrite");
      const store = transaction.objectStore("conversations");
      const get = store.get(id);
      get.onerror = () => reject(get.error || new Error(ui("errors.findChat")));
      get.onsuccess = () => {
        if (!get.result) return reject(new Error(ui("errors.findChat")));
        store.put({ ...get.result, name, miraExplicitName: name });
      };
      transaction.oncomplete = () => { database.close(); state.renameStoredRecord(id, name); renderChatTabs(); resolve(); };
      transaction.onerror = () => { database.close(); reject(transaction.error || new Error(ui("errors.renameChat"))); };
    };
  });
  const beginInlineRename = (row) => {
    const label = row?.querySelector("span.text-sm.font-medium") || row?.querySelector("span.truncate");
    if (!label || label.isContentEditable) return;
    const original = label.textContent.trim();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    label.contentEditable = "plaintext-only";
    label.spellcheck = spellCheckEnabled();
    label.setAttribute("aria-label", ui("threads.rename"));
    label.focus();
    const selection = getSelection(); const range = document.createRange(); range.selectNodeContents(label); selection.removeAllRanges(); selection.addRange(range);
    let finished = false;
    const controller = new AbortController();
    const finish = async (save) => {
      if (finished) return;
      finished = true;
      controller.abort();
      const next = label.textContent.replace(/\s+/g, " ").trim().slice(0, 200);
      label.contentEditable = "false";
      label.removeAttribute("contenteditable");
      label.removeAttribute("aria-label");
      if (!save || !next || next === original) { label.textContent = original; return; }
      label.textContent = next;
      try {
        await persistConversationName(row.dataset.conversationRow, next);
        row.title = next;
        const records = tabRecords();
        const record = records.find((item) => item.id === row.dataset.conversationRow);
        if (record) record.title = next;
        state.setTabRecords(projects.currentId(), records);
        state.clearRenderedSignature();
        renderChatTabs();
      } catch (error) { label.textContent = original; await showAppMessage(error.message); }
    };
    label.addEventListener("click", (event) => event.stopPropagation(), { signal: controller.signal });
    label.addEventListener("blur", () => finish(false), { once: true, signal: controller.signal });
    label.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Enter") { event.preventDefault(); finish(true); }
      else if (event.key === "Escape") { event.preventDefault(); finish(false); }
    }, { signal: controller.signal });
  };
  return Object.freeze({ tabRecords, titleFor, activeConversationRow, openConversationRow, openConversationId, rememberChatTab, renderChatTabs, persistConversationName, beginInlineRename });
}

export function revealActiveTab(rail) {
  // Reveal the tab horizontally without scrolling the enclosing transcript.
  const active = rail.querySelector('[data-active="true"]')?.getBoundingClientRect();
  const strip = rail.getBoundingClientRect();
  if (active) rail.scrollBy({left: Math.min(0, active.left - strip.left) + Math.max(0, active.right - strip.right)});
}

const tabLetters = new Intl.Segmenter(undefined, { granularity:"grapheme" });
function labelTabs(rail, compact) {
  rail.classList.toggle("mira-tabs__rail--compact", compact);
  for (const button of rail.querySelectorAll(".mira-tab__title")) {
    const full = button.getAttribute("aria-label") ?? button.title;
    let caption = "", count = 0;
    for (const {segment} of tabLetters.segment(full)) {
      if (++count > (compact ? 3 : 7)) { if (!compact) caption += "…"; break; }
      caption += segment;
    }
    if (compact && count > 3) {
      const ink = document.createElement("span");
      ink.className = "mira-tab__fade";
      ink.textContent = caption;
      button.replaceChildren(ink);
    } else button.textContent = caption;
  }
}

// Measure against the space available without the right control, so resizing
// back to an exact fit removes both arrows. The left uses the existing inset.
function mountThreadScroll(rail, ui) {
  const back = buildHistoryArrow("back", ui("shell.scrollTabsLeft"));
  const next = buildHistoryArrow("forward", ui("shell.scrollTabsRight"));
  for (const button of [back,next]) button.classList.add("mira-button--tab-scroll");
  back.classList.add("mira-button--tab-left");
  next.classList.add("mira-button--tab-right");
  back.hidden = next.hidden = true;
  labelTabs(rail, false);
  rail.before(back);
  rail.after(next);
  function ends() {
    back.disabled = rail.scrollLeft < 1;
    next.disabled = rail.scrollWidth - rail.clientWidth - rail.scrollLeft < 1;
  }
  function layout() {
    // Always compare the uncompressed footprint so closing the gaps cannot
    // cause a resize loop at the overflow boundary.
    const gap = parseFloat(getComputedStyle(rail.parentElement).columnGap);
    const available = rail.clientWidth + (next.hidden ? 0 : next.offsetWidth + gap);
    const n = rail.childElementCount;
    const minimum = n ? parseFloat(getComputedStyle(rail.firstElementChild).minWidth) : 0;
    const hide = n * minimum + (n - 1) * gap <= available;
    if (next.hidden !== hide) {
      back.hidden = next.hidden = hide;
      labelTabs(rail, !hide);
      revealActiveTab(rail);
    }
    ends();
  }
  for (const button of [back,next]) button.onclick = () => {
    const tab = rail.firstElementChild;
    if (!tab) return;
    const step = (tab.nextElementSibling?.offsetLeft ?? tab.offsetLeft + tab.offsetWidth) - tab.offsetLeft;
    rail.scrollBy({left:button === back ? -step : step});
    ends();
  };
  rail.addEventListener("scroll", ends, {passive:true});
  const observer = new ResizeObserver(layout);
  observer.observe(rail);
  if (rail.firstElementChild) observer.observe(rail.firstElementChild);
  layout();
  revealActiveTab(rail);
  return observer;
}
