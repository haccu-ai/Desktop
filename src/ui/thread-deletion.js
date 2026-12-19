export function createThreadDeletion({vendorDom, threadsUi, ui, showAppMessage, readThreadSnapshot, renderChatTabs, removalTimeoutMs = 10000}) {
  // Both stock delete actions await this confirmation. The vendor retains
  // ownership of the target, deletion transaction and fork policy.
  // Ids in `confirmed` were already confirmed by the bulk caller; each is consumed once.
  const confirmed = new Set();
  Object.defineProperty(globalThis, "__miraConfirmThreadDeletion", {
    value: (id, name) => confirmed.delete(id) ? true : showAppMessage(`Delete "${threadsUi.displayName(id, name)}"? This action cannot be undone.`,
      {confirmLabel:ui("common.delete"), variant:"delete"})
  });
  async function openConversationDelete(id, approved = false) {
    const row = vendorDom.conversationRow(id);
    row?.dispatchEvent(new MouseEvent("mouseover",{bubbles:true}));
    await Promise.resolve();
    const trigger = row?.querySelector("[data-dropdown-menu-trigger]");
    if (!trigger) return false;
    trigger.dispatchEvent(new PointerEvent("pointerdown",{button:0,pointerType:"mouse",bubbles:true,cancelable:true}));
    const findAction = () => {
      const open = document.querySelectorAll('[data-dropdown-menu-trigger][aria-expanded="true"]');
      if (open.length !== 1 || open[0] !== trigger) return null;
      const menu = vendorDom.stockPermissionPortal(trigger);
      return [...menu?.querySelectorAll('[role="menuitem"]') || []].find(item => /^Delete\b/.test(item.textContent.trim()));
    };
    const action = await new Promise(resolve => {
      const finish = value => { observer.disconnect(); clearTimeout(timer); resolve(value); };
      const check = () => { const item = findAction(); if (item) finish(item); };
      const observer = new MutationObserver(check);
      const timer = setTimeout(() => finish(null),1500);
      observer.observe(document.body,{childList:true,subtree:true});
      check();
    });
    if (!action) return false;
    if (approved) confirmed.add(id);
    try { action.click(); } finally { confirmed.delete(id); }
    return true;
  }

  const deletionCandidates = new Set();
  async function requestThreadDeletion(id) {
    if (await openConversationDelete(id)) deletionCandidates.add(id);
    else await showAppMessage("The delete option could not be opened. Reopen the thread and try again.");
  }
  function refreshRemoved() {
    for (const id of deletionCandidates) {
      if (vendorDom.conversationRow(id)) continue;
      deletionCandidates.delete(id);
      void readThreadSnapshot({catalogueOnly:true}).then(({records,unavailable}) => {
        if (unavailable || records.some(record => record.id === id)) return;
        for (const project of threadsUi.openProjects()) threadsUi.setTabRecords(project,threadsUi.tabRecords(project).filter(tab => tab.id !== id));
        renderChatTabs();
      });
    }
  }
  const rowGone = id => new Promise(resolve => {
    const started = Date.now();
    const poll = () => {
      if (!vendorDom.conversationRow(id)) resolve(true);
      else if (Date.now() - started >= removalTimeoutMs) resolve(false);
      else setTimeout(poll,50);
    };
    poll();
  });
  // Returns "" only when the vendor row is gone and the thread snapshot no longer lists the id.
  async function removeOne(id) {
    try {
      const opened = await openConversationDelete(id, true);
      if (!opened) return "The delete option could not be opened.";
      if (!await rowGone(id)) return "The conversation was not removed.";
      const {records,unavailable} = await readThreadSnapshot({catalogueOnly:true});
      if (unavailable) return "Deletion could not be verified.";
      return records.some(record => record.id === id) ? "The conversation still exists." : "";
    } catch {
      return "Deletion could not be verified.";
    }
  }
  let queue = Promise.resolve();
  async function removeBatch(ids) {
    const removed = [], failed = [];
    for (const id of new Set(Array.isArray(ids) ? ids : [])) {
      const reason = typeof id === "string" && id ? await removeOne(id) : "Invalid conversation id.";
      if (reason) failed.push({id,reason}); else removed.push(id);
    }
    if (removed.length) {
      for (const project of threadsUi.openProjects()) threadsUi.setTabRecords(project,threadsUi.tabRecords(project).filter(tab => !removed.includes(tab.id)));
      renderChatTabs();
    }
    return {removed, failed};
  }
  // The caller has already confirmed these ids once; runs the vendor deletion one thread at a time.
  function removeConfirmed(ids) {
    const result = queue.then(() => removeBatch(ids));
    queue = result.catch(() => {});
    return result;
  }
  return {request:requestThreadDeletion, refreshRemoved, removeConfirmed};
}
