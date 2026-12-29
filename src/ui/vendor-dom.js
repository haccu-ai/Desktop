// Recognition only: this module names the pinned stock UI fingerprints.
// Controllers retain all product policy and mutation after a node is found.
export function createVendorDom() {
  const visible = (element) => Boolean(element && !element.hidden && element.getAttribute("aria-hidden") !== "true" && (element.getClientRects().length || getComputedStyle(element).display !== "none"));
  const conversationRows = () => [...document.querySelectorAll("button[data-conversation-row]")];
  const conversationTitle = (row, fallback) => String(row?.getAttribute("title") || row?.querySelector("span.text-sm.font-medium")?.textContent || row?.textContent || fallback).replace(/\s+/g, " ").trim() || fallback;
  const activeConversationRow = () => conversationRows().find((row) => row.getAttribute("aria-current") === "page" || /(?:bg-muted|bg-foreground\/5)/.test(String(row.className)));
  const conversationRow = (id) => conversationRows().find((row) => row.dataset.conversationRow === id);
  const stockPermissionPortal = (trigger) => {
    const owned = trigger?.getAttribute("aria-controls") ? document.getElementById(trigger.getAttribute("aria-controls")) : null;
    if (owned) return owned;
    if (trigger?.getAttribute("aria-expanded") !== "true" && trigger?.dataset.state !== "open") return null;
    const portals = [...document.querySelectorAll('[data-slot="dropdown-menu-content"][data-state="open"]')].filter(visible);
    return portals.length === 1 ? portals[0] : null;
  };
  const managedPermissionFingerprint = (toolName, canonicalServerLabel, knownTrigger = null, requirePortal = true) => {
    const names = [...document.querySelectorAll(".font-semibold")].filter((node) => node.textContent.trim() === toolName && visible(node));
    if (names.length !== 1) return null;
    const candidates = [];
    for (const name of names) {
      let card = name.parentElement;
      for (let depth = 0; card && depth < 8; depth += 1, card = card.parentElement) {
        const triggers = [...card.querySelectorAll('[data-slot="dropdown-menu-trigger"]')].filter(visible);
        if (triggers.length === 1 && (!knownTrigger || triggers[0] === knownTrigger)) candidates.push({ card, trigger: triggers[0] });
      }
    }
    for (const candidate of candidates.filter((item, index, all) => all.findIndex((other) => other.card === item.card) === index)) {
      const labels = [...candidate.card.querySelectorAll(".font-semibold")].filter(visible).map((node) => node.textContent.trim());
      if (labels.length !== 2 || labels[0] !== toolName || labels[1] !== canonicalServerLabel) continue;
      const group = candidate.trigger.parentElement;
      const once = [...(group?.children || [])].filter((node) => node.matches?.("button") && node !== candidate.trigger);
      const deny = [...(group?.parentElement?.children || [])].filter((node) => node.matches?.("button"));
      const portal = stockPermissionPortal(candidate.trigger);
      const items = portal ? [...portal.querySelectorAll('[data-slot="dropdown-menu-item"]')] : [];
      if (once.length === 1 && deny.length === 1 && (!requirePortal || portal && items.length === 2)) return { ...candidate, once: once[0], deny: deny[0], portal, items };
    }
    return null;
  };
  const pendingManagedCards = (names) => [...names].flatMap((name) => [...document.querySelectorAll(".font-semibold")].filter((node) => node.textContent.trim() === name && visible(node)).map((node) => {
    let card = node.parentElement;
    while (card && !card.querySelector('[data-slot="dropdown-menu-trigger"]')) card = card.parentElement;
    return card ? { name, card } : null;
  }).filter(Boolean));
  const matchesStockSidebarFooterControl = (control, key) => ({ search: /(?:^|\s)search(?:\s|$)/i, mcp: /(?:^|\s)mcp(?: servers?)?(?:\s|$)/i, settings: /(?:^|\s)settings(?:\s|$)/i })[key]?.test(`${control.textContent || ""} ${control.getAttribute("aria-label") || ""} ${control.getAttribute("title") || ""} ${control.getAttribute("href") || ""}`.trim()) || false;
  const composer = () => document.querySelector("form.conversation-chat-form textarea")?.parentElement?.parentElement || null;
  const composerToolbar = () => composer()?.querySelector('div[style*="container-type"]') || null;
  const stockModelButton = (toolbar = composerToolbar()) => toolbar?.querySelector('button[data-local-ui-model-picker="true"]') || toolbar?.querySelector("button svg.lucide-package")?.closest("button") || null;
  const stockContextGauge = (toolbar = composerToolbar()) => toolbar?.querySelector("[data-context-gauge-trigger]") || null;
  const composerRightActionSlot = (toolbar = composerToolbar(), form = null) => {
    // Record and Send are separate stock actions; recognize the selector group
    // by its own pinned structure rather than the previous sibling of Send.
    return [...(toolbar?.children || [])].find((child) => child.matches("div.flex.items-center.gap-1\\.5")) || null;
  };
  return Object.freeze({ visible, conversationRows, conversationTitle, activeConversationRow, conversationRow, stockPermissionPortal, managedPermissionFingerprint, pendingManagedCards, matchesStockSidebarFooterControl, composer, composerToolbar, stockModelButton, stockContextGauge, composerRightActionSlot });
}

// The vendor's active chat may not have a mounted sidebar row after import.
// Only accept its identity when the visible route agrees.
export function visibleChatId(stock=globalThis.__miraReplyHistory?.active()){
  return stock?.id && location.hash==="#/chat/"+stock.id ? stock.id : "";
}

let creatingThread,canReuse=()=>true;
export function bindThreadReuse(check){canReuse=check}
// Unlike New Thread, coding must never adopt the current empty draft.
// Use the vendor store, including its normal preference and routing logic.
export async function openCodingThread(catalog,target){
  if(creatingThread)await creatingThread;
  const id=await catalog.start(target,()=>globalThis.__miraReplyHistory.create());
  document.dispatchEvent(new CustomEvent("mira-new-thread",{detail:id}));
  return id;
}
export function openEmptyThread() {
  const store = globalThis.__miraReplyHistory;
  const active = store.active();
  const composer = document.querySelector("form.conversation-chat-form textarea");
  if (active && canReuse(active.id) && !active.currNode && composer && !composer.value &&
      location.hash === "#/chat/" + active.id &&
      !document.querySelector("form.conversation-chat-form [data-attachment-id], form.conversation-chat-form .attachment-preview")) {
    document.dispatchEvent(new CustomEvent("mira-new-thread", {detail:active.id}));
    composer.focus();
    return;
  }
  creatingThread ??= store.create().then(id => {
    document.dispatchEvent(new CustomEvent("mira-new-thread", {detail:id}));
    return id;
  }).finally(() => { creatingThread = null; });
  return creatingThread;
}
