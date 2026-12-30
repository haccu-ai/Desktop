import { buildButton, buildDropdownChevron, buildStatus } from "./style-central.js";

// Use one disclosure from the first pending frame through saved activity.
// Only open stock reasoning sections, never a tool or its arguments.
const revealed = new WeakSet();
export function syncReplyDisclosure(row,ui,active = row.dataset.localUiTurnActive === "true") {
  let toggle = row.querySelector(":scope > .local-ui-conference-toggle");
  if (!active && live.has(row)) {
    live.delete(row);
    row.querySelector("[data-live-thinking]")?.remove();
    row.querySelector("[data-live-counts]")?.remove();
  }
  if (!active && !row.querySelector(".agentic-turn > [data-collapsible-root], .agentic-content > [data-collapsible-root]")) {
    toggle?.remove();
    row.querySelector("[data-mira-cost]")?.remove();
    row.classList.remove("local-ui-show-activity");
    return;
  }
  if (!toggle) {
    toggle = buildButton("",{variant:"conferenceDetail"});
    toggle.append(buildDropdownChevron(),document.createTextNode(""));
    toggle.setAttribute("aria-expanded","false");
    toggle.onclick = () => {
      const expanded = row.classList.toggle("local-ui-show-activity");
      toggle.setAttribute("aria-expanded",String(expanded));
      if (expanded) queueMicrotask(() => {
        if (row.isConnected && row.classList.contains("local-ui-show-activity")) revealReasoning(row,ui,true);
      });
    };
    row.prepend(toggle);
  }
  const label = ui(active ? "reasoning.processingReply" : "reasoning.thinking");
  if (toggle.getAttribute("aria-label") !== label) {
    toggle.setAttribute("aria-label",label);
    toggle.childNodes[1].nodeValue = label;
  }
  if (row.classList.contains("local-ui-show-activity")) revealReasoning(row,ui,false);
  return toggle;
}

function revealReasoning(row,ui,reopen) {
  for (const trigger of row.querySelectorAll(".agentic-content [data-collapsible-trigger]")) {
    if (!reopen && revealed.has(trigger)) continue;
    const text = trigger.querySelector("span.text-sm.font-medium")?.textContent.trim();
    if (![ui("reasoning.thinking"),ui("reasoning.thinkingActive"),"Reasoning","Reasoning...","Reasoning…"].includes(text)) continue;
    revealed.add(trigger);
    if (trigger.dataset.state === "closed") trigger.click();
  }
}

// Read only when requested. No text goes into a transcript, export or prompt.
export function bindReplyUsage(getChat, setting, ui) {
  const reads = new WeakMap();
  setting.addEventListener("change", () => {
    for (const line of document.querySelectorAll("[data-mira-cost] [data-price]")) line.remove();
  });
  function thinkingTrigger(row) {
    return row.querySelector(".local-ui-conference-toggle") ??
      [...row.querySelectorAll("[data-collapsible-trigger]")].find(control => /^(?:Thinking|Reasoning)(?:\.{3}|…)?$/i.test(control.textContent.trim()));
  }
  document.addEventListener("click", event => {
    const trigger = event.target.closest?.(".local-ui-conference-toggle,[data-collapsible-trigger]");
    if (trigger) void refresh(trigger);
  });
  return refresh;
  async function refresh(trigger) {
    const row = trigger?.closest(".chat-message-assistant");
    if (!row || trigger !== thinkingTrigger(row)) return;
    if (row.dataset.localUiTurnActive === "true") {
      showLiveCounts(row,ui);
      return;
    }
    if (!row.dataset.miraMessageId) return;
    const chat = getChat();
    if (!chat) return;
    const read = {}; reads.set(row,read);
    // The conference toggle has updated aria-expanded before its click bubbles.
    // The stock toggle commits its state during the vendor render.
    if (!trigger.classList.contains("local-ui-conference-toggle")) await new Promise(resolve => requestAnimationFrame(resolve));
    if (reads.get(row) !== read) return;
    const previous = row.querySelector("[data-mira-cost]");
    previous?.remove();
    if (trigger.getAttribute("aria-expanded") !== "true" && trigger.dataset.state !== "open") return;
    try {
      const id = row.dataset.miraMessageId;
      let key = "s:" + id;
      // DOM datasets store strings. Only integer-shaped IDs need the stock
      // store to distinguish an older numeric ID from its string namesake.
      if (/^-?(?:0|[1-9]\d*)$/.test(id)) {
        const matches = (await globalThis.__miraReplyHistory.rows(chat)).filter(message => String(message.id) === id);
        if (matches.length !== 1) return;
        if (typeof matches[0].id === "number") key = "n:" + id;
      }
      if (reads.get(row) !== read) return;
      const params = new URLSearchParams({chat, row:key});
      const response = await fetch("/_runtime/reply-usage?" + params);
      if (!response.ok) return;
      const speakers = await response.json();
      if (reads.get(row) !== read || !row.isConnected || row.dataset.miraMessageId !== id || getChat() !== chat) return;
      const line = buildStatus({tag:"div"}); line.dataset.miraCost = "";
      for (const {personaId,costs,usage} of speakers) {
        const speaker = personaId && [...row.querySelectorAll("strong a")].find(a => a.hash === "#mira-persona-" + personaId)?.textContent;
        for (const key of ["main","helper"]) {
          const partUsage = usage?.[key];
          if (!Number.isSafeInteger(partUsage?.tokens)) continue;
          const part = document.createElement("div");
          const label = tokenLabel(ui,key,partUsage.tokens);
          part.textContent = [speaker,label,partUsage.partial && ui("reasoning.partial")].filter(Boolean).join(" · ");
          line.append(part);
        }
        if (!setting.checked) continue;
        for (const cost of costs) {
          if (!["reported", "estimate"].includes(cost.kind) || !Number.isFinite(cost.usd)) continue;
          const text =
            (cost.kind === "reported" ? "Provider-reported cost: " : "Estimated cost: ") +
            new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",maximumFractionDigits:8}).format(cost.usd);
          const part = document.createElement("div");
          part.dataset.price = "";
          part.textContent = [speaker,cost.warm && "Cache warming",text].filter(Boolean).join(" · ");
          line.append(part);
        }
      }
      if (!line.childNodes.length) return;
      const content = trigger.closest("[data-collapsible-root]")?.querySelector("[data-collapsible-content]");
      if (content) content.prepend(line); else (row.querySelector(":scope > .local-ui-response-pending:not([data-live-speaker])") || trigger).after(line);
    } catch { /* Usage is optional and must not disrupt the transcript. */ }
  }
}

const live = new WeakMap();
const tokenLabel = (ui,key,n) => ui(key==="main"?"reasoning.mainTokens":"reasoning.helperTokens",{count:n.toLocaleString()});
export function showLiveCounts(row,ui,progress=live.get(row)) {
  if (progress) live.set(row,progress);
  let preview = row.querySelector("[data-live-thinking]");
  if (progress?.preview && row.classList.contains("local-ui-show-activity")) {
    if (!preview) {
      preview = buildStatus({tag:"div",role:"note"});
      preview.dataset.liveThinking = "";
      (row.querySelector("[data-live-counts]") ?? row.querySelector(":scope > .local-ui-conference-toggle"))?.after(preview);
    }
    if (preview.textContent !== progress.preview) preview.textContent = progress.preview;
  } else preview?.remove();
  let line = row.querySelector("[data-live-counts]");
  const values = ["main","helper"].filter(key=>Number.isSafeInteger(progress?.[key+"Tokens"]) && progress[key+"Tokens"]>0);
  if (!values.length || !row.classList.contains("local-ui-show-activity")) {
    line?.remove();
    return;
  }
  if (!line) {
    line = buildStatus({tag:"div"});
    line.dataset.miraCost = line.dataset.liveCounts = "";
    row.querySelector(":scope > .local-ui-conference-toggle").after(line);
  }
  const text = values.map(key=>tokenLabel(ui,key,progress[key+"Tokens"])).join(" · ");
  if (line.textContent !== text) line.textContent = text;
}
