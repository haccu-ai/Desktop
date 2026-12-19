import { markItemTooltip } from "./control-tooltip.js";
import { styleDisclosureCard, styleChoiceTableHeader } from "./control-card.js";
import { buildStatus } from "./control-status.js";
import { buildButton, enrolStockListRow, buildListRow, buildChoice } from "./style-central.js";
import { stockConfigStorageKey } from "./ui-constants.js";
import { shieldSvg } from "./icons.js";
// Visible stock-card adaptation only.  The bootstrap bridge retains all turn
// correlation and execution state; this controller only consumes its methods.
export function createMcpPermissions({ earlyBridge, vendorDom, managedHostToolNames, managedToolNames, managedConversationId, managedServerId, getAccessMode, api, ui }) {
  const managedToolIsEnabled = (name) => earlyBridge?.isManagedToolEnabled(name) ?? true;
  const setManagedToolEnabled = (name, enabled) => earlyBridge?.setManagedToolEnabled(name, enabled);
  const managedToolGroupIsEnabled = (group) => group.names.every(managedToolIsEnabled);
  const setManagedToolGroupEnabled = (group, enabled) => group.names.forEach((name) => setManagedToolEnabled(name, enabled));
  const managedToolAvailableAtMode = (name, accessMode) => earlyBridge?.isManagedToolAllowed(name, accessMode) ?? true;

  // Stock permission keys remain preferences, never proof of host access.
  // Read at decision time so an opt-out during location review takes effect.
  function automaticallyAllow(name) {
    try {
      const allowed = JSON.parse(localStorage.getItem("LlamaUi.alwaysAllowedTools"));
      return Array.isArray(allowed) && allowed.includes(`mcp-${managedServerId}:${name}`);
    } catch { return false; }
  }

  function canonicalManagedServerLabel() {
    try {
      const records = JSON.parse(JSON.parse(localStorage.getItem(stockConfigStorageKey) || "{}").mcpServers || "[]");
      const matches = records.filter((record) => record?.id === managedServerId);
      return matches.length === 1 && typeof matches[0].displayName === "string" ? matches[0].displayName : "";
    } catch { return ""; }
  }
  const failedCards = new WeakSet();
  const cards = () => vendorDom.pendingManagedCards(managedHostToolNames);
  const fingerprint = (name, trigger = null, portal = true) => vendorDom.managedPermissionFingerprint(name, canonicalManagedServerLabel(), trigger, portal);
  const fail = (card, turn) => {
    if (failedCards.has(card)) return;
    failedCards.add(card);
    if (turn) { turn.cancel(); return; }
    const conversationId = managedConversationId();
    if (conversationId) earlyBridge?.cancelLiveTurn(conversationId);
  };
  const pending = (name, card) => {
    const conversationId = managedConversationId();
    if (!conversationId) return null;
    const matches = (earlyBridge?.getManagedCalls(conversationId) || []).filter((call) => call.name === name);
    if (matches.length === 1) return { conversationId, call: matches[0] };
    const visible = cards().filter((candidate) => candidate.name === name).map((candidate) => candidate.card);
    const index = visible.findIndex((candidate) => candidate === card || candidate.contains(card) || card.contains(candidate));
    return visible.length === matches.length && index >= 0 ? { conversationId, call: matches[index] } : null;
  };
  const pathFor = (name, call) => {
    const value = name === "host_run" ? call?.arguments?.cwd || "~" : call?.arguments?.path;
    if (typeof value !== "string" || !value.trim()) return null;
    if (name === "host_read" || name === "host_write") return value.trim();
    return value.trim().replace(/^([a-z]:.*)$/i, windowsPath => windowsPath.replaceAll("\\", "/"));
  };
  const staleTurn = Object.freeze({ isCurrent: () => false, cancel() {} });
  const consume = (conversationId, call, turn) => { if (turn.isCurrent()) earlyBridge?.consumeManagedCall(conversationId, call); };
  function wireDecision(control, match, conversationId, call, turn, verdict) {
    if (control.dataset.localUiManagedConsume === "true") return;
    control.dataset.localUiManagedConsume = "true";
    control.addEventListener("click", event => {
      const state = verdict();
      if (state !== "current" && !(state === "changed" && control === match.deny)) {
        event.preventDefault(); event.stopImmediatePropagation();
        return settleStale(match, turn, state);
      }
      match.card.dataset.localUiManagedResolved = "true";
      consume(conversationId, call, turn);
    }, true);
  }
  function showLocation(card, path) {
    let label = card.querySelector("[data-local-ui-managed-location]");
    if (!label) { label = buildStatus({tag:"div", className:"local-ui-managed-location"}); label.dataset.localUiManagedLocation = "true"; label.classList.add("mira-status--single-line"); card.append(label); }
    label.textContent = path; label.title = path;
  }
  function adaptInclude(match, path, conversationId, call, turn, verdict) {
    showLocation(match.card, path);
    match.trigger.hidden = true;
    match.once.textContent = ui("protectedLocations.includeAction");
    if (match.once.dataset.localUiManagedInclude === "true") return;
    match.once.dataset.localUiManagedInclude = "true";
    match.once.addEventListener("click", async (event) => {
      if (match.once.dataset.localUiManagedIncludePass === "true") { delete match.once.dataset.localUiManagedIncludePass; match.card.dataset.localUiManagedResolved = "true"; consume(conversationId, call, turn); return; }
      event.preventDefault(); event.stopImmediatePropagation();
      const before = verdict();
      if (before !== "current") return settleStale(match, turn, before);
      match.once.disabled = true;
      try {
        await api("/_runtime/host-locations", { method: "POST", headers: { "content-type": "application/json", "x-ui-action": "include-location" }, body: JSON.stringify({ action: "include_path", path }) });
        const after = verdict();
        if (after !== "current") { settleStale(match, turn, after); return; }
        match.once.dataset.localUiManagedIncludePass = "true"; match.once.disabled = false; match.once.click();
      } catch (error) {
        match.once.disabled = false;
        const failed = verdict();
        if (failed !== "current") return settleStale(match, turn, failed);
        let status = match.card.querySelector("[data-local-ui-managed-location-error]");
        if (!status) { status = buildStatus({tag:"div", tone:"error", className:"local-ui-managed-location-error"}); status.dataset.localUiManagedLocationError = "true"; status.classList.add("mira-status--single-line"); match.card.append(status); }
        status.textContent = error.message;
      }
    }, true);
  }
  // "replaced": another wire turn owns the chat, so nothing here may act.
  // "detached": our turn is live but its card is gone, so end that turn only.
  // "changed": same live card, but shield, tool, call or location moved: deny it.
  function settleStale(match, turn, verdict) {
    if (verdict === "changed") match.deny.click();
    else if (verdict === "detached") turn.cancel();
  }
  async function reconcileCard(name, card) {
    if (card.dataset.localUiManagedResolved === "true" || card.dataset.localUiManagedAdapted === "true") return;
    if (!managedToolAvailableAtMode(name, getAccessMode())) return fail(card);
    const call = pending(name, card);
    if (!call) {
      const startedAt = Number(card.dataset.localUiManagedAwaitingCallAt || 0);
      if (!startedAt) {
        card.dataset.localUiManagedAwaitingCallAt = String(performance.now());
        setTimeout(reconcile, 40);
      } else if (performance.now() - startedAt > 500) fail(card);
      return;
    }
    delete card.dataset.localUiManagedAwaitingCallAt;
    let match = fingerprint(name);
    if (!match) {
      const basic = fingerprint(name, null, false);
      const portal = vendorDom.stockPermissionPortal(basic?.trigger);
      const ready = portal?.querySelectorAll('[data-slot="dropdown-menu-item"]').length === 2;
      if (basic && !ready) {
        const startedAt = Number(basic.trigger.dataset.localUiManagedOpeningAt || 0);
        if (!startedAt) {
          basic.once.disabled = true;
          basic.trigger.dataset.localUiManagedOpeningAt = String(performance.now());
          basic.trigger.click();
        } else if (performance.now() - startedAt > 500) fail(card);
        else requestAnimationFrame(reconcile);
        return;
      }
      return fail(card);
    }
    delete match.trigger.dataset.localUiManagedOpeningAt;
    if (match.once.dataset.localUiManagedResolved === "true") return;
    const path = pathFor(name, call.call);
    if (!path) return fail(card);
    // Once the stock menu is hidden this card cannot be fingerprinted
    // again. Never let a later observer bind it to a replacement turn.
    card.dataset.localUiManagedAdapted = "true";
    match.card.dataset.localUiManagedAdapted = "true";
    match.trigger.hidden = true;
    if (match.trigger.getAttribute("aria-expanded") === "true") match.trigger.click();
    match.once.disabled = true;
    const turn = earlyBridge?.captureLiveTurn?.(call.conversationId) ?? staleTurn;
    const verdict = () => {
      if (!turn.isCurrent() || match.card.dataset.localUiManagedResolved === "true") return "replaced";
      if (!card.isConnected || !match.card.isConnected) return "detached";
      const current = pending(name, card);
      return current?.conversationId === call.conversationId && current.call.id === call.call.id && pathFor(name, current.call) === path &&
        managedToolAvailableAtMode(name, getAccessMode()) && managedToolIsEnabled(name) ? "current" : "changed";
    };
    wireDecision(match.deny, match, call.conversationId, call.call, turn, verdict);
    let decision;
    try { decision = await api("/_runtime/host-locations/decision", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(name === "host_read" || name === "host_write" ? { filePath: path } : { path }) }); }
    catch { if (match.card.dataset.localUiManagedResolved !== "true") fail(card, turn); return; }
    const state = verdict();
    if (state !== "current") return settleStale(match, turn, state);
    if (decision.decision === "excluded") { match.deny.click(); return; }
    match.once.disabled = false;
    if (decision.decision !== "included") return adaptInclude(match, decision.path, call.conversationId, call.call, turn, verdict);
    wireDecision(match.once, match, call.conversationId, call.call, turn, verdict);
    if (getAccessMode() === "full" && automaticallyAllow(name)) { match.once.dataset.localUiManagedResolved = "true"; match.once.click(); }
  }

  // MCP page presentation belongs with the MCP permission adapter; execution stays stock.
  function reconcileServerPage({ productName, uiHtml, managedToolGroups }) {
    if (location.hash === "#/mcp-servers") {
      const heading = [...document.querySelectorAll("h1")].find((item) => item.textContent.trim() === ui("navigation.mcpServers"));
      let mcpPage = heading?.closest(".local-ui-mcp-page") || heading;
      while (mcpPage && mcpPage !== document.body && !mcpPage.querySelector('[data-slot="card"],[data-slot="empty"]')) mcpPage = mcpPage.parentElement;
      if (mcpPage === document.body) mcpPage = null;
      if (mcpPage) {
        mcpPage.classList.add("mira-page__shell","local-ui-right-pane-shell", "local-ui-mcp-page");
        const pageHeader = heading?.parentElement?.parentElement;
        pageHeader?.classList.add("mira-page__heading", "local-ui-right-pane-header");
        heading?.parentElement?.classList.add("local-ui-right-pane-title");
        let newServerButton = pageHeader?.querySelector(".local-ui-mcp-new-button");
        if (pageHeader && !newServerButton) {
          newServerButton = buildButton("", {variant:"newServer"});
          newServerButton.textContent = ui("mcp.newAction");
          newServerButton.addEventListener("click", () => {
            const stockAddButton = [...mcpPage.querySelectorAll("button")].find((button) => button !== newServerButton && button.textContent.trim() === "Add New Server");
            stockAddButton?.click();
          });
          pageHeader.append(newServerButton);
        }
        const serverList = mcpPage.querySelector(':scope>div:has(>[data-slot="card"],>[data-slot="empty"])');
        if (serverList) {
          serverList.classList.add("mira-list", "mira-list--sections", "local-ui-pane-list");
          serverList.style.removeProperty("grid-template-columns");
        }
        for (const item of mcpPage.querySelectorAll('[data-slot="card"]')) {
          const serverHeader = item.firstElementChild;
          const managedLabel = ui("mcp.displayName", { productName });
          const managedServer = [...serverHeader?.querySelectorAll("span") || []].some((label) => label.textContent.trim() === managedLabel);
          item.classList.toggle("local-ui-managed-mcp-server", managedServer);
          for (const label of serverHeader?.querySelectorAll("span") || []) if (label.textContent.trim() === ui("mcp.toolsHeading")) label.hidden = true;
          if (managedServer) {
            const serverSwitch = serverHeader?.querySelector('[role="switch"]');
            (serverSwitch?.parentElement || serverSwitch)?.setAttribute("data-local-ui-managed-server-control", "true");
            for (const badge of serverHeader?.querySelectorAll('[data-slot="badge"]') || []) {
              if (badge.textContent.trim().toUpperCase() === "HTTP") badge.setAttribute("data-local-ui-managed-server-detail", "true");
            }
          }
          const body = [...item.children].find((child) => child !== serverHeader && !child.classList.contains("mt-auto"));
          styleDisclosureCard(item, serverHeader, body, {flat:managedServer});
          const toolTrigger = [...item.querySelectorAll('[data-slot="collapsible-trigger"]')].find((button) => /\btools? available\b/i.test(button.textContent));
          if (toolTrigger) {
            if (toolTrigger.getAttribute("aria-expanded") !== "true") toolTrigger.click();
            toolTrigger.classList.add("local-ui-mcp-tools-trigger");
            toolTrigger.tabIndex = -1;
            toolTrigger.setAttribute("aria-hidden", "true");
            const toolRoot = toolTrigger.closest('[data-slot="collapsible"]');
            toolRoot?.querySelector(":scope>.local-ui-mcp-tools-subhead")?.remove();
            const toolContent = toolRoot?.querySelector(':scope>[data-slot="collapsible-content"]');
            toolContent?.classList.add("mira-list--disclosed","mira-list--unbounded");
            let columnHeader = toolRoot?.querySelector(":scope>.local-ui-mcp-tool-header");
            if (managedServer && toolRoot && !columnHeader) {
              columnHeader = document.createElement("div");
              columnHeader.className = "local-ui-tool-header local-ui-mcp-tool-header";
              styleChoiceTableHeader(columnHeader);
              columnHeader.innerHTML = `<span class="local-ui-tool-header-spacer" aria-hidden="true"></span><span class="local-ui-tool-header-choice">${uiHtml("mcp.enabledHeading")}</span><span class="local-ui-tool-header-choice">${uiHtml("access.level")}</span>`;
              toolContent?.before(columnHeader);
            } else if (!managedServer) columnHeader?.remove();
            const toolList = toolContent?.firstElementChild;
            toolList?.classList.remove("space-y-3");
            toolList?.classList.add("mira-list", "local-ui-pane-list");
            for (const row of toolList?.children || []) {
              if (row.dataset.localUiManagedGroup) continue;
              enrolStockListRow(row, "mcpTool");
              const toolBadge = row.querySelector('[data-slot="badge"]');
              const toolName = row.dataset.localUiManagedToolName || toolBadge?.textContent.trim() || "";
              if (managedServer && managedToolNames.has(toolName)) {
                row.dataset.localUiManagedToolName = toolName;
                row.classList.add("local-ui-managed-native-tool-row");
              }
              const description = row.querySelector("p");
              if (description?.textContent.trim()) {
                row.classList.add("mira-tooltip--below");
                row.dataset.localUiTooltip = description.textContent.trim();
                markItemTooltip(row);
                row.setAttribute("aria-description", description.textContent.trim());
                row.tabIndex = 0;
                description.classList.add("local-ui-mcp-tool-description");
              }
            }
            if (managedServer && toolList) {
              for (const group of managedToolGroups) {
                let groupRow = toolList.querySelector(`:scope>[data-local-ui-managed-group="${group.id}"]`);
                if (!groupRow) {
                  groupRow = buildListRow("managedTools");
                  groupRow.dataset.localUiManagedGroup = group.id;
                  groupRow.tabIndex = 0;
                  groupRow.innerHTML = `<span class="local-ui-managed-tool-label"></span><span class="mira-row__choice local-ui-tool-choice">${buildChoice({flush:true, attributes:{"data-local-ui-group-enabled":""}}).outerHTML}</span><span class="mira-row__choice local-ui-tool-choice local-ui-tool-choice--permission"><span class="mira-icon-key" data-local-ui-access-mode="${group.mode}" role="img" aria-label="${uiHtml(`access.${group.mode}`)}">${shieldSvg("", "field")}</span></span>`;
                  toolList.append(groupRow);
                  const enabled = groupRow.querySelector("[data-local-ui-group-enabled]");
                  enabled.addEventListener("change", () => setManagedToolGroupEnabled(group, enabled.checked));
                }
                const label = groupRow.querySelector(".local-ui-managed-tool-label");
                label.textContent = ui(group.labelKey);
                groupRow.dataset.localUiTooltip = ui(`${group.labelKey}Help`);
                markItemTooltip(groupRow);
                groupRow.setAttribute("aria-description", groupRow.dataset.localUiTooltip);
                const enabled = groupRow.querySelector("[data-local-ui-group-enabled]");
                enabled.checked = managedToolGroupIsEnabled(group);
                enabled.indeterminate = !enabled.checked && group.names.some(managedToolIsEnabled);
                enabled.setAttribute("aria-label", ui("mcp.enableTool", { toolName: ui(group.labelKey) }));
              }
            }
          }
          const logTrigger = [...item.querySelectorAll('[data-slot="collapsible-trigger"]')].find((button) => /^Connection Log\b/i.test(button.textContent.trim()));
          const logRoot = logTrigger?.closest('[data-slot="collapsible"]');
          if (serverHeader && logRoot && logRoot.parentElement !== serverHeader) serverHeader.append(logRoot);
          const connectionFooter = [...item.children].find((child) => child.classList.contains("mt-auto") || child.classList.contains("local-ui-mcp-connection-footer"));
          if (serverHeader && connectionFooter) {
            connectionFooter.classList.add("local-ui-mcp-connection-footer");
            if (managedServer) connectionFooter.setAttribute("data-local-ui-managed-server-detail", "true");
            if (connectionFooter.parentElement !== serverHeader) serverHeader.append(connectionFooter);
          }
        }
        for (const empty of mcpPage.querySelectorAll('[data-slot="empty"]')) {
          if (!empty.querySelector("button")) continue;
          empty.classList.add("mira-card--empty-action","local-ui-mcp-add-server");
          const title = empty.querySelector('[data-slot="empty-title"]');
          const description = empty.querySelector('[data-slot="empty-description"]');
          if (title) title.textContent = ui("mcp.addServer");
          if (description) description.textContent = ui("mcp.addServerHint");
          const action = empty.querySelector("button");
          action?.classList.add("mira-button--stretched");
          action?.setAttribute("aria-label", ui("mcp.addServer"));
        }
      }
      const createPage = [...document.querySelectorAll('[data-slot="dialog-content"]')].find((dialog) => ["Add New MCP Server", ui("mcp.newTitle")].includes(dialog.querySelector('[data-slot="dialog-title"]')?.textContent.trim()));
      if (createPage) {
        createPage.classList.add("mira-page--overlay","local-ui-mcp-create-page");
        const createOverlay = createPage.previousElementSibling;
        if (createOverlay?.matches('[data-slot="dialog-overlay"]')) createOverlay.classList.add("local-ui-mcp-create-overlay");
        const createClose = [...createPage.children].find((child) => child.matches("button") && child.textContent.trim() === "Close");
        createClose?.classList.add("local-ui-mcp-create-close");
        const createHeader = createPage.querySelector('[data-slot="dialog-header"]');
        createHeader?.classList.add("local-ui-right-pane-header");
        const createTitle = createHeader?.querySelector('[data-slot="dialog-title"]');
        if (createTitle) createTitle.textContent = ui("mcp.newTitle");
        const recommendationsHeading = [...createPage.querySelectorAll("h3")].find((item) => item.textContent.trim() === "Recommended Servers");
        recommendationsHeading?.classList.add("local-ui-right-pane-subheading");
        recommendationsHeading?.parentElement?.parentElement?.classList.add("mira-page__group");
        const form = createPage.querySelector("form");
        const formBody = form?.firstElementChild;
        formBody?.classList.add("mira-form__group--body");
        if (formBody && !formBody.querySelector(".local-ui-mcp-third-party-warning")) {
          const warning = buildStatus({tone:"muted", className:"local-ui-mcp-third-party-warning"});
          warning.classList.add("mira-status--paragraph");
          warning.textContent = ui("mcp.thirdPartyWarning");
          formBody.prepend(warning);
        }
        const createActions = form?.querySelector('[data-slot="dialog-footer"]');
        for (const action of createActions?.querySelectorAll("button") ?? []) action.classList.add("mira-button", "mira-button--action");
        createActions?.classList.add("mira-dialog-actions", "mira-action-row", "local-ui-create-actions");
        const saveButton = form?.querySelector('button[type="submit"]');
        if (saveButton) {
          saveButton.classList.add("mira-button--primary", "local-ui-save");
          saveButton.textContent = ui("common.save");
        }
        const cancelButton = [...(form?.querySelectorAll("button") || [])].find((button) => button.textContent.trim() === ui("common.cancel"));
        cancelButton?.classList.add("local-ui-create-cancel");
      }
    }
  }

  function reconcile() {
    for (const { name, card } of cards()) {
      if (card.dataset.localUiManagedReconciling === "true") continue;
      card.dataset.localUiManagedReconciling = "true";
      void reconcileCard(name, card).finally(() => { delete card.dataset.localUiManagedReconciling; });
    }
  }
  return Object.freeze({ reconcile, reconcileServerPage });
}
