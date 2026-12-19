import { styleBylineName } from "./control-heading.js";
import { buildButton, buildDropdownChevron } from "./style-central.js";
import { attachReplyActions } from "./reply-actions.js";
// The stock renderer owns the Markdown nodes. Paint a single outline per
// participant without moving those nodes or altering the saved conversation.
export const palette = ["#80a9c3", "#bd96b6", "#88b29d", "#cbad79", "#a89bcc", "#c89282"];
export function personaColour(persona) {
  let hash = 0;
  for (const letter of persona.id || persona.title || "") hash = (31 * hash + letter.charCodeAt(0)) >>> 0;
  return persona.colour || palette[hash % palette.length];
}

// Keep the model's own opening paragraph as the preview when a longer
// response omits the requested heading. The stored response stays intact.
export const contributionBlocks = new WeakMap();
const actionRows = new WeakMap();
export function speakerActionRow(first) { return actionRows.get(first); }
const detailToggles = new WeakMap();
function setDisclosure(toggle, expanded) {
  toggle.setAttribute("aria-expanded", String(expanded));
  if (!toggle.firstElementChild) toggle.append(buildDropdownChevron(), toggle.getAttribute("aria-label"));
}
function foldDetails(section, refresh) {
  const blocks = section.blocks;
  const split = blocks.findIndex(node => node.matches("h2,h3,h4") && node.textContent.trim().toLowerCase() === "more detail");
  const explicit = split >= 2 && split < blocks.length - 1;
  const anchor = explicit ? blocks[split] : blocks[1];
  if (!explicit && (blocks.length < 3 || !anchor.matches("p") ||
      !blocks.slice(2).some(node => node.matches("h1,h2,h3,h4,ul,ol,table,pre")) &&
      blocks.slice(1).reduce((size,node) => size + node.textContent.length, 0) < 600)) return;
  let toggle = detailToggles.get(section.first);
  if (!toggle) {
    toggle = buildButton("", {variant:"detail"});
    toggle.setAttribute("aria-label", "More detail");
    setDisclosure(toggle, false);
    detailToggles.set(section.first,toggle);
  }
  if (anchor.nextElementSibling !== toggle) anchor.after(toggle);
  toggle.onclick = () => {
    setDisclosure(toggle, toggle.getAttribute("aria-expanded") !== "true");
    refresh();
  };
  const expanded = toggle.getAttribute("aria-expanded") === "true";
  for (const [index,block] of blocks.entries()) {
    block.hidden = explicit && index === split || index > (explicit ? split : 1) && !expanded;
  }
  if (!expanded) section.last = toggle;
}

export function observePersonaReplies(list, ui) {
  let pending = false;
  const observed = new Set();
  const dirty = new Set();
  const sizes = new ResizeObserver(entries => { for (const entry of entries) mark(entry.target); });
  const selector = ".chat-message-assistant";
  function mark(row) {
    if (!row) return;
    dirty.add(row);
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; render(); });
  }
  function refresh() { document.querySelectorAll(selector).forEach(mark); }
  function render() {
    const people = list();
    for (const row of observed) if (!row.isConnected) { sizes.unobserve(row); observed.delete(row); }
    for (const row of dirty) {
      if (!row.isConnected) continue;
      if (!observed.has(row)) { observed.add(row); sizes.observe(row); }
      const live = row.querySelector(":scope > [data-live-speaker]");
      if (live) {
        const matches = people.filter(person => person.title === live.dataset.liveSpeaker);
        if (matches.length === 1) live.style.setProperty("--mira-speaker-colour", personaColour(matches[0]));
        else live.style.removeProperty("--mira-speaker-colour");
      }
      const sections = [];
      let hasUnattributedContent = false;
      const previousPass = new Set(row.querySelectorAll("[data-mira-pass]"));
      for (const body of row.querySelectorAll(".markdown-content")) {
        if (body.closest("[data-collapsible-root]")) continue;
        let section;
        for (const block of body.children) {
          if (block.matches("[data-transcript-editor]")) continue;
          const para = block.matches("p") ? block : block.querySelector(":scope > p:first-child");
          const strong = para?.firstElementChild?.matches("strong:only-child") && para.textContent === para.firstElementChild.textContent && para.firstElementChild;
          const link = strong && strong.querySelector("a[href^='#mira-persona-']");
          const person = link ? people.find(p => link.hash === "#mira-persona-" + p.id) :
            strong && people.find(p => strong.textContent === p.title || strong.textContent.startsWith(p.title + " · "));
          if (person || link) {
            section = { first:para, last:para, blocks:[], colour:personaColour(person || {id:link.hash.slice("#mira-persona-".length)}) };
            sections.push(section);
            if (person && !link && strong.textContent !== person.title) styleBylineName(strong, person.title);
            if (link) { link.removeAttribute("target"); link.tabIndex = -1; link.onclick = event => event.preventDefault(); }
            block.classList.add("mira-prose__byline","local-ui-speaker-heading");
          }
          if (!section && block.textContent.trim()) hasUnattributedContent = true;
          if (section) {
            const contents = block.matches(".markdown-block") ? [...block.children] : [block];
            for (const element of contents) { if (element.matches(".local-ui-persona-detail,.local-ui-speaker-actions,[data-transcript-editor]")) continue; element.classList.add("mira-prose__inset","local-ui-speaker-block"); section.blocks.push(element); section.last = element; }
          }
        }
      }
      for (const section of sections) {
        section.first.classList.toggle("local-ui-speaker-marker-only", section.blocks.length === 1);
      }
      const answers = sections.filter(section => section.blocks.length > 1);
      const activity = row.querySelector(".agentic-turn > [data-collapsible-root], .agentic-content > [data-collapsible-root]");
      const hasActivity = Boolean(activity);
      let toggle = row.querySelector(":scope > .local-ui-conference-toggle");
      if (hasActivity && !toggle) {
        toggle = buildButton("", {variant:"conferenceDetail"});
        toggle.setAttribute("aria-label", ui("reasoning.thinking"));
        setDisclosure(toggle, false);
        toggle.onclick = () => {
          const expanded = row.classList.toggle("local-ui-show-activity");
          setDisclosure(toggle, expanded);
          mark(row);
        };
        row.prepend(toggle);
      } else if (!hasActivity && toggle) {
        toggle.remove();
        row.classList.remove("local-ui-show-activity");
      }
      toggle?.classList.toggle("mira-pulse--during-turn", !live);
      row.toggleAttribute("data-mira-speaker-actions",answers.length > 0 && answers.every(a => a.first.querySelector('strong a[href^="#mira-persona-"]')));
      const occurrences = new Map();
      const spokenAnswers = [];
      for (const answer of answers) {
        contributionBlocks.set(answer.first,[...answer.blocks]);
        const heading = answer.first.querySelector("strong");
        const id = heading?.querySelector("a")?.hash?.slice("#mira-persona-".length);
        // Count hidden contributions too: edits address the stored occurrence.
        const occurrence = occurrences.get(id) || 0;
        if (id) occurrences.set(id, occurrence + 1);
        const address = answer.blocks[1];
        const directed = address.matches("p") && people.some(person => address.textContent.trim() === "↳ " + person.title);
        // A matching name in ordinary Markdown is not evidence of a persona.
        if (heading?.querySelector('a[href^="#mira-persona-"]') &&
            answer.blocks.length <= 3 && answer.blocks.slice(1).every(block => block.matches("p")) &&
            /^(?:↳ [^\n]+\n+)?pass[.!]?$/i.test(answer.blocks.slice(1).map(block => block.textContent.trim()).join("\n"))) {
          for (const block of answer.blocks) {
            previousPass.delete(block);
            block.toggleAttribute("data-mira-pass", true);
          }
          actionRows.get(answer.first)?.remove();
          actionRows.delete(answer.first);
          detailToggles.get(answer.first)?.remove();
          detailToggles.delete(answer.first);
          continue;
        }
        if (directed) {
          address.classList.add("mira-prose__attribution");
          answer.blocks.splice(1, 1);
        }
        spokenAnswers.push(answer);
        let toolbar = actionRows.get(answer.first);
        if (!toolbar) {
          toolbar = document.createElement("div");
          toolbar.className = "mira-toolbar--inline local-ui-speaker-actions";
          actionRows.set(answer.first, toolbar);
        }
        if (id) {
          attachReplyActions(row,toolbar,[row.dataset.miraMessageId,id,occurrence]);
        }
        const original = row.querySelector("button:has(svg.lucide-copy):not(.local-ui-copy-speaker, .markdown-content *, [data-collapsible-root] *)");
        if (!original || !heading || toolbar.querySelector(".local-ui-copy-speaker:not([data-reply-action])")) continue;
        const copy = original.cloneNode(true);
        copy.removeAttribute("id"); copy.classList.add("local-ui-copy-speaker");
        copy.setAttribute("aria-label","Copy this reply"); copy.dataset.localUiTooltip = "Copy this reply";
        copy.onclick = async event => {
          event.stopPropagation();
          try {
            await navigator.clipboard.writeText(contributionBlocks.get(answer.first).slice(1).map(node=>node.textContent).join("\n\n"));
            copy.dataset.localUiTooltip = "Copied";
          } catch { copy.dataset.localUiTooltip = "Could not copy this reply"; }
        };
        const firstAction = toolbar.querySelector("[data-reply-action]");
        toolbar.insertBefore(copy,firstAction);
      }
      for (const block of previousPass) block.removeAttribute("data-mira-pass");
      row.toggleAttribute("data-mira-pass", !live && !hasUnattributedContent && answers.length > 0 &&
        answers.length === sections.length && !spokenAnswers.length);
      for (const section of spokenAnswers) foldDetails(section, () => mark(row));
      for (const answer of spokenAnswers) {
        const toolbar = actionRows.get(answer.first);
        if (answer.last.nextElementSibling !== toolbar) answer.last.after(toolbar);
        answer.last = toolbar;
      }
      const bounds = row.getBoundingClientRect();
      const outlines = [...row.querySelectorAll(":scope > .local-ui-speaker-outline")];
      spokenAnswers.forEach(({ first, last, colour }, index) => {
        let outline = outlines[index];
        if (!outline) {
          outline = document.createElement("div");
          outline.className = "mira-prose__outline local-ui-speaker-outline";
          outline.setAttribute("aria-hidden", "true");
          row.append(outline);
        }
        outline.style.setProperty("--mira-speaker-colour", colour);
        const start = first.getBoundingClientRect(), end = last.getBoundingClientRect();
        Object.assign(outline.style, { left:(start.left-bounds.left)+"px", top:(start.top-bounds.top)+"px",
          width:start.width+"px", height:(end.bottom-start.top)+"px" });
      });
      outlines.slice(spokenAnswers.length).forEach(outline => outline.remove());
    }
    dirty.clear();
  }
  new MutationObserver(changes => {
    for (const change of changes) {
      const target = change.target.nodeType === 1 ? change.target : change.target.parentElement;
      const row = target?.closest(selector);
      if (row) mark(row);
      else for (const added of change.addedNodes) {
        if (added.nodeType !== 1) continue;
        if (added.matches(selector)) mark(added);
        else added.querySelectorAll(selector).forEach(mark);
      }
      if (change.removedNodes.length && !row) {
        for (const previous of observed) if (!previous.isConnected) { sizes.unobserve(previous); observed.delete(previous); }
      }
    }
  }).observe(document.body, { childList:true, subtree:true, characterData:true });
  window.addEventListener("resize", refresh);
  refresh();
  return refresh;
}
