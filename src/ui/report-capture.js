import { reportPassages } from "./report-passages.js";
import { originalTitle } from "./tooltip-title.js";
import { contributionBlocks, speakerActionRow } from "./persona-replies.js";

// Only preserve ordinary web, mail and fragment destinations. Never let
// destination punctuation terminate a generated Markdown link.
export function reportLink(label, href) {
  if (!href || !/^(?:https?:\/\/|mailto:|#)/i.test(href) || /[\s<>\\\x00-\x1f\x7f]/.test(href)) return label;
  if (!href.startsWith("#") && !URL.canParse(href)) return label;
  const destination = href.replaceAll("(", "%28").replaceAll(")", "%29");
  return `[${label.trim().replace(/[\\[\]]/g, "\\$&")}](${destination})`;
}

// Capture only the selected transcript, independently of draft editing or delivery.
export function createReportCapture(activeConversationRow) {
  const chatMessageElements = () => [...document.querySelectorAll(".chat-message-user,.chat-message-assistant")].filter((element) => !element.closest("dialog"));
  const visibleMessageText = (root) => {
    const blockTags = new Set(["DIV", "P", "LI", "UL", "OL", "PRE", "BLOCKQUOTE", "SECTION", "ARTICLE", "H1", "H2", "H3", "H4", "H5", "H6"]);
    const visit = (node) => {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent || "";
      if (node.nodeType !== Node.ELEMENT_NODE) return "";
      const element = node; const tag = element.tagName; const classes = typeof element.className === "string" ? element.className : "";
      if (["BUTTON", "SVG", "STYLE", "SCRIPT", "INPUT", "TEXTAREA"].includes(tag) || (element.hidden && !element.classList.contains("local-ui-speaker-block")) || element.getAttribute("aria-hidden") === "true") return "";
      if (element.matches("[data-mira-pass],[data-passage-annotations],[data-transcript-editor],[data-local-ui-export-choice],[data-mira-cost],details:not([open]) *") || /(?:reasoning|thinking|message-stat|timing)/i.test(classes)) return "";
      if (tag === "BR") return "\n";
      let content = [...element.childNodes].map(visit).join("");
      if ((tag === "STRONG" || tag === "B") && content.trim()) content = `**${content.trim()}**`;
      if (tag === "A" && element.hash?.startsWith("#mira-persona-") && element.closest(".local-ui-speaker-heading")) {
        const model = originalTitle(element);
        return model ? content + " · " + model : content;
      }
      if (tag === "A" && content.trim()) content = reportLink(content, element.getAttribute("href"));
      if (tag === "CODE" && content.trim()) content = `\`${content}\``;
      return blockTags.has(tag) ? `\n${content}\n` : content;
    };
    const preferred = root.classList.contains("chat-message-user") ? root.querySelector(".chat-message-user-bubble") || root : root;
    const value = visit(preferred).replace(/\u00a0/g, " ").replace(/[ \t]+\n/g, "\n").replace(/\n[ \t]+/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    return value.split("\n").filter((line) => !/^\s*(?:copy|edit|delete|regenerate|continue|more)\s*$/i.test(line) && !/\b(?:tokens?\/s|tok\/s|tokens? per second)\b/i.test(line)).join("\n").trim();
  };
  const selectionTargets = () => chatMessageElements().flatMap(row => {
    const speakers = [...row.querySelectorAll("p")].filter(p => contributionBlocks.has(p));
    return (speakers.length ? speakers : [row]).filter(target => !target.closest("[data-mira-pass]"));
  });
  const contentFor = target => contributionBlocks.get(target)?.map(block => visibleMessageText(block)).join("\n\n") || visibleMessageText(target);
  const hasExportableContent = () => chatMessageElements().some(row => Boolean(visibleMessageText(row)));
  // A speaker's action strip is a sibling, not part of their Markdown.
  const actionRow = target => contributionBlocks.has(target) ? speakerActionRow(target)
    : target.querySelector("button:not(.markdown-content *, [data-collapsible-root] *) svg.lucide-copy")?.closest("button")?.parentElement;
  const choice = target => actionRow(target)?.querySelector("[data-local-ui-export-choice] input");
  // Keep speaker identity local to the captured selection. A bold first line
  // alone may be ordinary content, and Markdown still needs the original.
  const speakerMessages = new WeakSet();
  const passageIds = new WeakMap();
  const transientIds = new WeakMap();
  function messageIdentity(row) {
    if (row.dataset.miraMessageId) return row.dataset.miraMessageId;
    if (!transientIds.has(row)) transientIds.set(row,"transient:"+crypto.randomUUID());
    return transientIds.get(row);
  }
  // Older groups are vendor records, not extra rendered DOM. Use the same
  // stored passage identities as the reader and keep selection local to this chat.
  let cache;
  function earlier() {
    const chat = activeConversationRow()?.dataset.conversationRow;
    const history = document.querySelector("[data-mira-history]")?.miraHistory;
    if (!chat || !history) return [];
    const entries = history.earlier();
    if (!entries.length || entries[0].message.convId!==chat) return [];
    if (cache?.chat===chat && cache.entries===entries) return cache.items;
    // Never include private tool results or intermediate assistant requests in reports.
    const messages = entries.map(({message,toolMessages})=>
      toolMessages.findLast(m=>m.role==="assistant" && m.content?.length) ?? message);
    const items = reportPassages({messagesByConversation:new Map([[chat,messages]])},[{id:chat}]);
    cache = {chat,entries,items};
    return items;
  }
  const presets = new Set();
  // Passages a role preset covers but the reader explicitly unticked: id -> role.
  const exceptions = new Map();
  const setPreset = (role,on=true) => {
    if (role===null) { presets.clear(); exceptions.clear(); return; }
    if (on) presets.add(role); else presets.delete(role);
    for (const [id,owner] of exceptions) if (owner===role) exceptions.delete(id);
  };
  const selectedRole = role => presets.has(role);
  const setExceptions = entries => {
    exceptions.clear();
    for (const [id,role] of entries) if (presets.has(role)) exceptions.set(id,role);
  };
  const exceptionEntries = () => [...exceptions];
  const covered = p => selectedRole(p.role) && !exceptions.has(p.id);
  function olderMessages(selectedOnly) {
    return earlier().filter(p=>!selectedOnly || covered(p)).map(p=>{
      const message={role:p.role,content:p.personaId ? "**"+p.speaker+"**\n"+p.text : p.text};
      passageIds.set(message,p.id);
      if (p.personaId) speakerMessages.add(message);
      return message;
    });
  }
  const annotatedId = target => actionRow(target)?.querySelector("[data-passage-annotations]")?.dataset.passageAnnotations;
  const unresolved = new WeakSet();
  const visibleMessages = selectedOnly => selectionTargets()
    .filter(target => !selectedOnly || choice(target)?.checked)
    .map(target => {
      const message = {role:target.closest(".chat-message-user") ? "user" : "assistant",content:contentFor(target)};
      if (contributionBlocks.has(target) && target.querySelector('strong a[href^="#mira-persona-"]')) speakerMessages.add(message);
      if (selectedOnly) {
        const row = target.closest(".chat-message-user,.chat-message-assistant");
        const id = annotatedId(target);
        const part = [...row.querySelectorAll("p")].filter(p=>contributionBlocks.has(p)).indexOf(target);
        if (!id) unresolved.add(message);
        passageIds.set(message,id || JSON.stringify([activeConversationRow()?.dataset.conversationRow,
          messageIdentity(row), Math.max(0,part)]));
      }
      return message;
    })
    .filter(message => message.content);
  const exportableMessages = (selectedOnly=false) => olderMessages(selectedOnly).concat(visibleMessages(selectedOnly));
  function selectionSummary() {
    const boxes = selectionTargets().map(choice).filter(Boolean);
    const hidden = earlier(), hiddenOn = hidden.filter(covered);
    const count = boxes.filter(box => box.checked).length + hiddenOn.length;
    const prompts = boxes.filter(box => box.closest(".chat-message-user"));
    const totalPrompts = prompts.length + hidden.filter(p=>p.role==="user").length;
    const selectedPrompts = prompts.filter(box => box.checked).length + hiddenOn.filter(p=>p.role==="user").length;
    const totalResponses = boxes.length + hidden.length - totalPrompts;
    // A role counts as chosen only when every one of its passages is selected.
    return {count, user:totalPrompts>0 && selectedPrompts===totalPrompts,
      assistant:totalResponses>0 && count-selectedPrompts===totalResponses};
  }
  return { selectionSummary, setPreset, selectedRole, setExceptions, exceptionEntries, chatMessageElements, hasExportableContent, selectionTargets, actionRow, choice, exportableMessages, annotatedId,
    speakerMessages, passageIds, unresolved, messageIdentity };
}
