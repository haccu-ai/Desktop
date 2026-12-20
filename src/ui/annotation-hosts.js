import { headingSearch } from "./workspace-search.js";
import { generationStopButton } from "./response-view.js";
import { annotationPair } from "./annotation-controls.js";
import { reportPassages } from "./report-builder.js";

export function entityItem(kind, record) {
  return {id:JSON.stringify([kind,String(record.id)]), kind, name:record.name, text:""};
}

export function annotateHeading(title,kind,record) {
  const line = kind==="thread" ? title : title.parentElement;
  line.querySelector("[data-heading-annotations]")?.remove();
  const previous = line.nextElementSibling;
  if (previous?.matches("[data-heading-editor]") && previous.nextElementSibling?.matches("[data-heading-tags]")) previous.nextElementSibling.remove();
  if (line.nextElementSibling?.matches("[data-heading-editor]")) line.nextElementSibling.remove();
  const search = line.querySelector(":scope > .mira-field-group--inline-search");
  const owner = record && JSON.stringify([kind,record.id]);
  if (search && search.dataset.searchOwner !== owner) search.remove();
  if (!record) return;
  const slot = document.createElement("div");
  slot.dataset.headingEditor = "";

  line.after(slot);
  if (kind !== "thread") {
    slot.dataset.headingOverlay = "";
    slot.className = "mira-annotation__overlay";
    const strip = document.createElement("div");
    strip.className = "mira-stack mira-stack--flow";
    strip.dataset.headingTags = "";
    strip.hidden = true;
    slot.after(strip);
  }
  const pair = annotationPair(entityItem(kind,record),slot,{activeThread:kind==="thread"});
  if (kind === "thread") pair.classList.add("mira-annotation__pair--trailing");
  pair.dataset.headingAnnotations = "";
  line.insertBefore(pair,line.querySelector(":scope > [data-pane-toggle],:scope > .local-ui-management-title-menu"));
  if (kind !== "thread" && !line.querySelector(":scope > .mira-field-group--inline-search")) {
    const control = headingSearch(kind);
    control.dataset.searchOwner = owner;
    pair.before(control);
  }
}

// A persona reply may open with unattributed text. It has no speaker strip, so it must not
// count against the strips or every speaker's controls are withheld.
export function stripPassages(items, strips, message) {
  const content = message?.content;
  const body = typeof content === "string" ? content :
    (Array.isArray(content) ? content : []).filter(x => x.type === "text").map(x => x.text).join("\n");
  const first = body.search(/^\*\*\[.+?\]\(#mira-persona-/m);
  const preface = first > 0 && body.slice(0,first).trim() !== "";
  return preface && items?.length === strips.length + 1 && strips.every(s => s.classList?.contains("local-ui-speaker-actions"))
    ? items.slice(1) : items;
}

// The vendor groups tool runs under the opening call. Its answer is a separate
// stored message. Keep the opening ID for usage and other row-level actions.
const answerId = row => row?.dataset.miraAnswerId || row?.dataset.miraMessageId;

// Resolve only exact stored identities. Never associate annotations by displayed
// text or the ordinal of a message in a scrolled/branched conversation.
export function transcriptAnnotations(active, readMessages, title) {
  // The pinned chat strip sits inside a fixed-height flex frame. Keep the
  // editor after that frame, not inside it. Persona rows are already standalone.
  const frame = strip => strip.closest(".local-ui-speaker-actions, .relative.h-6") || strip;
  let revision = 0, lastKey = "", previous = [], retry, retries = 0;
  return function sync(entries) {
    const chat = active()?.dataset.conversationRow;
    const groups = new Map();
    const generating = generationStopButton();
    const pending = generating && entries.at(-1)?.target.closest(".chat-message-assistant");
    for (const {target,strip} of entries) {
      const row = target.closest(".chat-message-user,.chat-message-assistant");
      if (!row?.dataset.miraMessageId || row===pending) continue;
      if (!groups.has(row)) groups.set(row,[]);
      groups.get(row).push(strip);
    }
    const key = JSON.stringify([chat,...Array.from(groups,([row,strips])=>[answerId(row),strips.length])]);
    if (lastKey === key && previous.length===entries.length && previous.every((s,i)=>s===entries[i].strip)) return;
    clearTimeout(retry);
    if (lastKey !== key) retries = 0;
    const token = ++revision;
    previous = entries.map(e=>e.strip);
    lastKey = key;
    const activeStrips = new Set(Array.from(groups.values()).flat());
    for (const pair of document.querySelectorAll("[data-passage-annotations]")) {
      const strip = pair.parentElement;
      const [thread,id] = JSON.parse(pair.dataset.passageAnnotations);
      if (chat!==thread || !activeStrips.has(strip) || answerId(strip.closest("[data-mira-message-id]"))!==String(id)) {
        pair.remove();
        if (frame(strip).nextElementSibling?.matches("[data-transcript-editor]")) frame(strip).nextElementSibling.remove();
      }
    }
    const activeFrames = new Set(Array.from(activeStrips, frame));
    for (const old of document.querySelectorAll("[data-transcript-editor]")) {
      if (!activeFrames.has(old.previousElementSibling)) old.remove();
    }
    if (!chat || !groups.size) return;
    // IndexedDB may still be settling when a new strip first appears.
    // Retry missing rows or incomplete speaker groups, never bind by a guessed index.
    function retryMissing() {
      if (token !== revision) return;
      if (retries >= 3) { lastKey = ""; return; }
      retry = setTimeout(()=>{
        if (token !== revision || active()?.dataset.conversationRow !== chat) return;
        previous = [];
        sync(entries);
      },100 * 4 ** retries++);
    }
    void readMessages(chat).then(messages=>{
      if (revision!==token || active()?.dataset.conversationRow!==chat) return;
      const passages = reportPassages({messagesByConversation:new Map([[chat,messages]])},[{id:chat,name:title()}]);
      const ids = new Set(messages.map(message=>String(message.id)));
      let unsettled = [...groups.keys()].some(row=>!ids.has(answerId(row)));
      const byId = new Map();
      for (const item of passages) {
        const id = String(JSON.parse(item.id)[1]);
        if (!byId.has(id)) byId.set(id,[]);
        byId.get(id).push(item);
      }
      for (const [row,strips] of groups) {
        const items = stripPassages(byId.get(answerId(row)),strips,
          messages.find(message=>String(message.id)===answerId(row)));
        if (items?.length!==strips.length) {
          if (strips.some(s=>s.classList?.contains("local-ui-speaker-actions"))) unsettled = true;
          continue;
        }
        strips.forEach((strip,i)=>{
          if (!strip.isConnected) return;
          const item = items[i];
          const old = strip.querySelector("[data-passage-annotations]");
          if (old?.dataset.passageAnnotations===item.id) return;
          old?.remove();
          if (frame(strip).nextElementSibling?.matches("[data-transcript-editor]")) frame(strip).nextElementSibling.remove();
          const slot = document.createElement("div");
          slot.className = "mira-annotation__editor";
          slot.dataset.transcriptEditor = "";
          frame(strip).after(slot);
          const pair = annotationPair(item,slot);
          pair.dataset.passageAnnotations = item.id;
          strip.append(pair);
        });
      }
      if (unsettled) retryMissing();
      else retries = 0;
    }).catch(retryMissing);
  };
}
