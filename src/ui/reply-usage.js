import { buildStatus } from "./style-central.js";

// Look up usage on opening Thinking, including after a restart. It is never
// saved as reasoning text or inserted in a future model prompt.
export function bindReplyUsage(getChat, setting) {
  let reads = new WeakMap();
  setting.addEventListener("change", () => {
    if (setting.checked) return;
    reads = new WeakMap();
    for (const line of document.querySelectorAll("[data-mira-cost]")) line.remove();
  });
  function thinkingTrigger(row) {
    return row.querySelector(".local-ui-conference-toggle") ??
      [...row.querySelectorAll("[data-collapsible-trigger]")].find(control => /^(?:Thinking|Reasoning)(?:\.{3}|…)?$/i.test(control.textContent.trim()));
  }
  document.addEventListener("click", async event => {
    if (!setting.checked) return;
    const trigger = event.target.closest?.(".local-ui-conference-toggle,[data-collapsible-trigger]");
    const row = trigger?.closest(".chat-message-assistant");
    if (!row?.dataset.miraMessageId || trigger !== thinkingTrigger(row)) return;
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
      for (const {personaId,costs} of speakers) {
        const speaker = personaId && [...row.querySelectorAll("strong a")].find(a => a.hash === "#mira-persona-" + personaId)?.textContent;
        for (const cost of costs) {
          if (!["reported", "estimate"].includes(cost.kind) || !Number.isFinite(cost.usd)) continue;
          const text =
            (cost.kind === "reported" ? "Provider-reported cost: " : "Estimated cost: ") +
            new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",maximumFractionDigits:8}).format(cost.usd);
          const part = document.createElement("div");
          part.textContent = [speaker,cost.warm && "Cache warming",text].filter(Boolean).join(" · ");
          line.append(part);
        }
      }
      if (!line.childNodes.length) return;
      const content = trigger.closest("[data-collapsible-root]")?.querySelector("[data-collapsible-content]");
      if (content) content.append(line); else trigger.after(line);
    } catch { /* Pricing is optional and must not disrupt the transcript. */ }
  });
}
