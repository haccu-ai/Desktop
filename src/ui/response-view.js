import { bindReplyUsage, syncReplyDisclosure, showLiveCounts } from "./reply-usage.js";
import { styleTurnActivity, buildStatus } from "./control-status.js";
// Streaming-response presentation and transcript anchoring. It owns no model,
// provider, project or conversation persistence state.
export function generationStopButton() {
  const form = document.querySelector("form.conversation-chat-form");
  return [...(form?.querySelectorAll("button") || [])].find(button =>
    /^Stop$/i.test(button.textContent.trim()) || /^Stop(?: generation| generating)?$/i.test(button.getAttribute("aria-label") || ""));
}

// Extend only the vendor display list, preserving the first mounted row's viewport position.
function bindOlderRows(scroller,signal) {
  let previous = scroller.scrollTop, pending = false;
  function earlier() {
    if (pending || scroller.scrollTop > scroller.clientHeight) return;
    const host = scroller.querySelector("[data-mira-history]");
    const anchor = host?.querySelector("[data-mira-message-id]");
    if (!anchor) return;
    const y = anchor.getBoundingClientRect().top;
    if (!host.miraHistory?.more()) return;
    pending = true;
    requestAnimationFrame(()=>{
      if (!signal.aborted && anchor.isConnected && host.contains(anchor)) {
        scroller.scrollTop += anchor.getBoundingClientRect().top - y;
        previous = scroller.scrollTop;
      }
      pending = false;
    });
  }
  scroller.addEventListener("scroll",()=>{
    if (scroller.scrollTop < previous) earlier();
    previous = scroller.scrollTop;
  },{passive:true,signal});
  scroller.addEventListener("wheel",event=>{
    if (event.deltaY<0 && scroller.scrollTop===0) earlier();
  },{passive:true,signal});
}

export function createResponseView({ ui, chatTabs, getActiveConversationId, costingSetting }) {
  const refreshUsage = bindReplyUsage(getActiveConversationId, costingSetting, ui);
  let responseScroller = null;
  let responseAnchorRequest = null;
  let responseAnchorSequence = 0;
  let responseAnchorScheduled = false;
  let responseContentObserver = null;
  let observedResponseAssistant = null;

  // MIRA's shell scrolls the parent of the vendor chat screen. Follow its
  // layout while a reopened transcript settles, until the reader takes over.
  let landingRoute, landingScreen, landingObserver;
  function stopLanding() {
    landingObserver?.disconnect();
    landingObserver = null;
  }
  function syncLanding() {
    const route = location.hash;
    const screen = responseScroller?.querySelector(".chat-screen");
    if (route === landingRoute && screen === landingScreen) return;
    stopLanding();
    landingRoute = route;
    landingScreen = screen;
    if (!screen || !route.startsWith("#/chat/")) return;
    const align = () => {
      if (landingObserver && screen.isConnected && location.hash === route && screen.querySelector(".chat-message-assistant")) {
        responseScroller.scrollTop = responseScroller.scrollHeight;
      }
    };
    landingObserver = new ResizeObserver(align);
    landingObserver.observe(screen);
    requestAnimationFrame(align);
  }
  let generationProgress = null;
  const retryingSpeakers = new Map();
  globalThis.addEventListener("mira-generation-progress", (event) => {
    const value = event.detail;
    if (!value?.conversationId || value.conversationId !== getActiveConversationId?.()) return;
    if ((!responseAnchorRequest || responseAnchorRequest.conversationId !== value.conversationId) && generationStopButton()) resumeResponseAnchor(value.conversationId);
    if (responseAnchorRequest?.conversationId !== value.conversationId) return;
    if (responseAnchorRequest.runToken && responseAnchorRequest.runToken !== value.runToken) return;
    responseAnchorRequest.runToken = value.runToken;
    const speaker = value.position ?? 0;
    if (value.phase === "retrying") retryingSpeakers.set(speaker, value);
    if (value.phase === "retry-ended" && !retryingSpeakers.delete(speaker)) return;
    generationProgress = value;
    syncResponseAnchor();
  });
  globalThis.addEventListener("mira-preflight-status", () => syncResponseAnchor());
  function resumeResponseAnchor(id) {
    beginResponseAnchor();
    responseAnchorRequest.resumed = true;
    const live = globalThis.__miraActiveProgress?.(id);
    if (!live) return;
    generationProgress = live;
    responseAnchorRequest.runToken = live.runToken;
    responseAnchorRequest.priorAssistant = null;
    if (live.phase === "retrying") retryingSpeakers.set(live.position ?? 0, live);
  }
  function progressText() {
    if (globalThis.__miraPreflightCompacting?.(responseAnchorRequest?.conversationId)) return ui("messages.compactingHistory");
    const retry = retryingSpeakers.values().next().value;
    if (retry) {
      const status = ui("messages.retrying", retry);
      return retry.speaker ? retry.speaker + ": " + status : status;
    }
    if (generationProgress?.phase === "compacting") return ui("messages.compactingHistory");
    if (generationProgress?.speaker) return ui("messages.conferenceProgress", generationProgress);
    if (!generationProgress || generationProgress.tokens === 0) return "";
    return ui("messages.generatedTokens", { count: `${generationProgress.estimated ? "~" : ""}${generationProgress.tokens.toLocaleString()}` });
  }
  // The stock shimmer sits *after* the tool history. Keep a single status
  // next to Thinking instead, even when stock replaces its progress node.
  function syncNativeProgress(assistant, isGenerating) {
    let mounted = false;
    for (const label of document.querySelectorAll(".chat-screen .shimmer-text")) {
      if (label.closest(".markdown-content")) continue;
      if (!label.dataset.localUiProgress && !/^(?:Processing(?:\.{3}|…| \([\d.]+%\))?|Preparing response(?:\.{3}|…)|Initializing(?:\.{3}|…))$/.test(label.textContent.trim())) continue;
      if (isGenerating && assistant?.contains(label)) {
        mounted = true;
        if (!label.hidden) {
          label.dataset.localUiProgress = "true";
          label.hidden = true;
        }
      } else if (label.dataset.localUiProgress) {
        label.hidden = false;
        delete label.dataset.localUiProgress;
      }
    }
    return mounted;
  }
  function latestAssistant() { return [...document.querySelectorAll(".chat-message-assistant")].at(-1) || null; }
  function clearResponseAnchorPadding() {
    for (const transcript of document.querySelectorAll("[data-local-ui-anchor-base-padding]")) {
      transcript.style.paddingBottom = transcript.dataset.localUiAnchorBasePadding;
      delete transcript.dataset.localUiAnchorBasePadding;
      delete transcript.dataset.localUiAnchorExtra;
    }
  }
  function manualScroll() {
    try { return JSON.parse(localStorage.getItem("LlamaUi.config") || "{}").disableAutoScroll === true; }
    catch { return false; }
  }
  function beginResponseAnchor(edited = false) {
    stopLanding();
    clearResponseAnchorPadding();
    generationProgress = null;
    retryingSpeakers.clear();
    responseAnchorRequest = { id: ++responseAnchorSequence, conversationId: getActiveConversationId?.(), edited, manualScroll: manualScroll(), priorAssistant: latestAssistant(), anchored: false, initialPositioned: false, seenGenerating: false, userMoved: false, startedAt: performance.now() };
    document.querySelector(".local-ui-response-pending")?.remove();
  }
  function scheduleResponseAnchor(assistant) {
    if (!responseScroller || !assistant || responseAnchorScheduled || responseAnchorRequest?.manualScroll || responseAnchorRequest?.userMoved) return;
    const requestId = responseAnchorRequest?.id;
    responseAnchorScheduled = true;
    requestAnimationFrame(() => {
      responseAnchorScheduled = false;
      if (!responseScroller || !assistant.isConnected || responseAnchorRequest?.id !== requestId || responseAnchorRequest.userMoved) return;
      const tabBottom = chatTabs.getBoundingClientRect().bottom;
      const responseRect = assistant.getBoundingClientRect();
      const footerTop = document.querySelector(".local-ui-composer-footer")?.getBoundingClientRect().top || innerHeight;
      let desiredScrollTop = responseScroller.scrollTop;
      if (!responseAnchorRequest.initialPositioned) {
        desiredScrollTop = Math.max(0, responseScroller.scrollTop + responseRect.top - tabBottom - 12);
        responseAnchorRequest.initialPositioned = true;
      } else if (responseRect.bottom > footerTop - 12) {
        desiredScrollTop = Math.max(0, responseScroller.scrollTop + responseRect.bottom - footerTop + 12);
      }
      const availableScrollTop = Math.max(0, responseScroller.scrollHeight - responseScroller.clientHeight);
      const shortfall = desiredScrollTop - availableScrollTop;
      if (shortfall > 1) {
        const transcript = assistant.parentElement?.parentElement;
        if (transcript && transcript.parentElement?.classList.contains("chat-screen")) {
          if (!transcript.dataset.localUiAnchorBasePadding) transcript.dataset.localUiAnchorBasePadding = getComputedStyle(transcript).paddingBottom || "0px";
          const extra = (Number(transcript.dataset.localUiAnchorExtra) || 0) + Math.ceil(shortfall);
          transcript.dataset.localUiAnchorExtra = String(extra);
          transcript.style.paddingBottom = `calc(${transcript.dataset.localUiAnchorBasePadding} + ${extra}px)`;
        }
      }
      responseAnchorRequest.programmaticScroll = true;
      responseScroller.scrollTop = desiredScrollTop;
      requestAnimationFrame(() => { if (responseAnchorRequest?.id === requestId) responseAnchorRequest.programmaticScroll = false; });
    });
  }
  function syncActiveResponseIndicator(assistant, isGenerating) {
    for (const candidate of document.querySelectorAll('.chat-message-assistant[data-local-ui-turn-active="true"]')) {
      if (isGenerating && candidate === assistant) continue;
      styleTurnActivity(candidate, false);
      const disclosure = syncReplyDisclosure(candidate,ui);
      if (disclosure?.getAttribute("aria-expanded") === "true") void refreshUsage(disclosure);
      candidate.querySelector(".local-ui-response-turn-spinner")?.remove();
    }
    if (!isGenerating || !assistant) return;
    styleTurnActivity(assistant, true);
  }
  function updateProgress(assistant, liveSpeaker) {
    const toggle = syncReplyDisclosure(assistant,ui,true);
    let status = assistant.querySelector(":scope > .local-ui-response-pending");
    if (!status) {
      status = buildStatus({tag:"div", className:"local-ui-response-pending"});
      status.classList.add(liveSpeaker ? "mira-status--speaker" : "mira-status--thinking");
      status.append(document.createElement(liveSpeaker ? "strong" : "div"));
    }
    const caption = status.firstElementChild;
    const text = progressText();
    if (caption.textContent !== text) caption.textContent = text;
    if (liveSpeaker && status.dataset.liveSpeaker !== liveSpeaker) status.dataset.liveSpeaker = liveSpeaker;
    if (liveSpeaker) {
      if (status.parentElement !== assistant) assistant.insertBefore(status, assistant.querySelector(":scope > .info"));
    } else if (toggle.nextElementSibling !== status) toggle.after(status);
    showLiveCounts(assistant,ui,generationProgress);
    let spinner = assistant.querySelector(".local-ui-response-turn-spinner");
    if (!spinner) {
      spinner = document.createElement("span");
      spinner.className = "mira-spinner mira-spinner--sm local-ui-response-turn-spinner";
      spinner.setAttribute("aria-hidden", "true");
    }
    const percent = generationProgress?.phase === "prefill" && !retryingSpeakers.size ? generationProgress.percent : null;
    const measured = Number.isInteger(percent) && percent >= 0 && percent <= 100;
    if (measured && spinner.getAttribute("aria-valuenow") !== String(percent)) {
      spinner.removeAttribute("aria-hidden");
      spinner.setAttribute("role", "progressbar");
      spinner.setAttribute("aria-label", ui("reasoning.processingReply"));
      spinner.setAttribute("aria-valuenow", String(percent));
      spinner.classList.add("mira-spinner--measured");
    } else if (!measured && spinner.hasAttribute("aria-valuenow")) {
      spinner.classList.remove("mira-spinner--measured");
      for (const attr of ["role", "aria-label", "aria-valuenow"]) spinner.removeAttribute(attr);
      spinner.setAttribute("aria-hidden", "true");
    }
    if (spinner.parentElement !== toggle) toggle.append(spinner);
  }
  function observeStreamingResponse(assistant, isGenerating) {
    if (!isGenerating || !assistant) {
      responseContentObserver?.disconnect();
      responseContentObserver = null;
      observedResponseAssistant = null;
      return;
    }
    if (observedResponseAssistant === assistant) return;
    responseContentObserver?.disconnect();
    observedResponseAssistant = assistant;
    responseContentObserver = new MutationObserver(() => scheduleResponseAnchor(assistant));
    responseContentObserver.observe(assistant, { childList: true, subtree: true, characterData: true });
  }
  function syncResponseAnchor() {
    syncLanding();
    // The vendor handles Enter directly, without a DOM submit event.
    const id = getActiveConversationId?.();
    if (responseAnchorRequest && responseAnchorRequest.conversationId !== id) responseAnchorRequest = null;
    if (!responseAnchorRequest && generationStopButton()) resumeResponseAnchor(id);
    const request = responseAnchorRequest;
    if (!request || document.querySelector('.chat-message-user textarea[placeholder="Edit your message..."]')) return;
    // A chat reopened during preflight has no progress yet to tell its pending row from a prior reply.
    if (request.resumed && globalThis.__miraPreflightCompacting?.(id)) request.priorAssistant = null;
    const assistant = latestAssistant();
    const isGenerating = generationStopButton();
    const native = syncNativeProgress(assistant, isGenerating);
    const current = assistant && (native || request.edited || assistant !== request.priorAssistant);
    const liveSpeaker = isGenerating && current && (retryingSpeakers.values().next().value || generationProgress)?.speaker;
    for (const status of document.querySelectorAll(".local-ui-response-pending")) {
      if (!isGenerating || !current || status.parentElement !== assistant ||
          Boolean(status.dataset.liveSpeaker) !== Boolean(liveSpeaker)) status.remove();
    }
    syncActiveResponseIndicator(assistant, isGenerating && current);
    observeStreamingResponse(assistant, isGenerating);
    if (isGenerating) request.seenGenerating = true;
    if (!request.seenGenerating) {
      if (performance.now() - request.startedAt > 1500) responseAnchorRequest = null;
      return;
    }
    if (!current) {
      if (!isGenerating) responseAnchorRequest = null;
      return;
    }
    request.anchored = true;
    scheduleResponseAnchor(assistant);
    if (isGenerating) updateProgress(assistant, liveSpeaker);
    if (!isGenerating) responseAnchorRequest = null;
  }
  let listenerLifetime;
  function bindTranscriptScroller(scroller) {
    if (!scroller || responseScroller === scroller) return;
    listenerLifetime?.abort();
    listenerLifetime = new AbortController();
    responseScroller = scroller;
    bindOlderRows(scroller,listenerLifetime.signal);
    const markUserMoved = () => { if (responseAnchorRequest?.anchored) responseAnchorRequest.userMoved = true; };
    for (const event of ["wheel", "touchstart", "pointerdown"]) scroller.addEventListener(event, stopLanding, { passive: true });
    scroller.ownerDocument.addEventListener("keydown", e => {
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(e.key)) stopLanding();
    }, { signal: listenerLifetime.signal });
    let touchStartY = null;
    scroller.addEventListener("wheel", (event) => { if (event.deltaY < 0) markUserMoved(); }, { passive: true });
    scroller.addEventListener("touchstart", (event) => { touchStartY = event.touches[0]?.clientY ?? null; }, { passive: true });
    scroller.addEventListener("touchmove", (event) => {
      const currentY = event.touches[0]?.clientY;
      if (touchStartY !== null && Number.isFinite(currentY) && currentY > touchStartY + 4) markUserMoved();
      if (Number.isFinite(currentY)) touchStartY = currentY;
    }, { passive: true });
    scroller.addEventListener("touchend", () => { touchStartY = null; }, { passive: true });
    scroller.addEventListener("scroll", () => {
      const request = responseAnchorRequest;
      if (!request || request.programmaticScroll) return;
      if (scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 24) request.userMoved = false;
    }, { passive: true });
  }
  function reconcilePresentation({ modelSelector, preferences, modelFullName, composer }) {
    const activeModelContext = modelSelector.activeContext();
    const contextText = activeModelContext > 0 ? ui("model.contextLoaded", { context: activeModelContext.toLocaleString() }) : ui("model.statusUnavailable");
    for (const element of document.querySelectorAll("[data-context-menu-content] *,[data-context-gauge-content] *,[data-radix-popper-content-wrapper] *,[role='menu'] *")) {
      if (element.children.length || !/(?:available context size|context info available|only visible once the model is loaded)/i.test(element.textContent || "")) continue;
      element.textContent = contextText;
    }
    for (const button of document.querySelectorAll("button")) {
      if (/^\s*Load model\s*$/i.test(button.textContent || "") && !button.closest("#local-ui-model-dialog")) button.hidden = true;
    }
    for (const trigger of document.querySelectorAll('.chat-message-assistant [data-collapsible-trigger]')) {
      const reasoningLabel = [...trigger.querySelectorAll("span")].find((span) => /^Reasoning(?:\.{3}|…)?$/.test(span.textContent.trim()));
      if (!reasoningLabel) continue;
      const active = /(?:\.{3}|…)$/.test(reasoningLabel.textContent.trim());
      reasoningLabel.textContent = active ? ui("reasoning.thinkingActive") : ui("reasoning.thinking");
      reasoningLabel.classList.toggle("mira-status--thinking", active);
    }
    for (const heading of document.querySelectorAll(".chat-message-assistant .markdown-content h1,.chat-message-assistant .markdown-content h2,.chat-message-assistant .markdown-content h3,.chat-message-assistant .markdown-content h4,.chat-message-assistant .markdown-content h5,.chat-message-assistant .markdown-content h6")) {
      const firstText = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT).nextNode();
      if (firstText) firstText.textContent = firstText.textContent.replace(/^(?:[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\uFE0E\uFE0F\u200D\u20E3]+\s*)+/u, "");
    }
    const responseModelNames = modelSelector.responseModelNames();
    const activeModelFullName = modelSelector.activeModelName();
    const modelNames = [...responseModelNames].map(modelFullName);
    const hoveredEllipsis = document.querySelector('[data-local-ui-ellipsis-trigger="true"]:hover');
    const hoveredSidebarMain = document.querySelector("aside .local-ui-sidebar-primary-row:hover");
    const hoveredSidebarChild = document.querySelector("aside .local-ui-sidebar-children [data-local-ui-item-tooltip='true']:hover");
    for (const tooltip of document.querySelectorAll('[data-slot="tooltip-content"]')) {
      const hoverTips = preferences.hoverTipState();
      const suppress = !hoverTips.hoverTipsEnabled
        || !hoverTips.controlHoverTipsEnabled
        || (!hoverTips.ellipsisHoverTipsEnabled && Boolean(hoveredEllipsis))
        || (!hoverTips.sidebarMainHoverTipsEnabled && Boolean(hoveredSidebarMain))
        || (!hoverTips.sidebarChildHoverTipsEnabled && Boolean(hoveredSidebarChild));
      if (suppress) {
        tooltip.style.setProperty("display", "none", "important");
        tooltip.dataset.localUiSuppressedTooltip = "true";
      } else if (tooltip.dataset.localUiSuppressedTooltip === "true") {
        tooltip.style.removeProperty("display");
        delete tooltip.dataset.localUiSuppressedTooltip;
      }
      const text = tooltip.textContent.trim();
      if (text && (modelNames.some((name) => name === text) || text === "Change model…")) {
        tooltip.textContent = activeModelFullName || modelNames.find((name) => name === text) || text;
        tooltip.dataset.localUiModelTooltip = "true";
      }
    }
    for (const info of document.querySelectorAll(".chat-message-assistant .info")) {
      const walker = document.createTreeWalker(info, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (responseModelNames.has(node.textContent.trim())) {
          node.parentElement.style.display = "none";
          node.parentElement.dataset.localUiHiddenResponseModel = "true";
        }
      }
    }
  }
  function bindRegeneration() {
    document.addEventListener("click", event => {
      if (event.target?.closest?.('button[aria-label="Regenerate"]')) beginResponseAnchor(true);
    }, true);
  }
  return Object.freeze({ bindRegeneration, beginResponseAnchor, syncResponseAnchor, bindTranscriptScroller, reconcilePresentation });
}
