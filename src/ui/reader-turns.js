import { buildButton } from "./style-central.js";
import { iconMarkup } from "./icons.js";
import { readAnnotationStatus } from "./annotation-store.js";
import { ANNOTATIONS_CHANGED_EVENT } from "./annotation-controls.js";
import { matchedTags, isNoteMatch } from "./reader-matches.js";

// Expand the Note editor in place through the existing marker control.
export function openNote(container) {
  const marker = container.querySelector('[data-annotation-kind="note"]');
  if (marker && marker.getAttribute("aria-expanded") !== "true") marker.click();
}

export function copyButton(passage) {
  const button = buildButton("", {className:"mira-button--icon local-ui-reader-copy"});
  button.innerHTML = iconMarkup("copy",{size:"md"});
  const label = passage.role === "user" || passage.speaker === "Assistant" ? "Copy" : "Copy " + passage.speaker + "'s turn";
  button.setAttribute("aria-label",label);
  button.dataset.localUiTooltip = label;
  button.onclick = () => { void navigator.clipboard?.writeText(passage.text); };
  return button;
}

// Tags stay visible beside the turn and follow the shared store, so a write
// from either editor repaints the strip without reopening the reader.
function tagStrip(passage, terms, signal) {
  const strip = document.createElement("div");
  strip.className = "mira-stack mira-stack--flow local-ui-reader-tagstrip mira-reader__tags";
  strip.setAttribute("aria-label","Tags");
  const paint = tags => {
    const matched = matchedTags(tags,terms);
    strip.hidden = !tags.length;
    strip.replaceChildren(...tags.map(tag => {
      const chip = document.createElement("span");
      chip.className = "mira-annotation__tag-chip";
      const label = document.createElement("span");
      label.textContent = tag;
      chip.append(label);
      if (matched.has(tag)) chip.dataset.matched = "true";
      return chip;
    }));
  };
  strip.hidden = true;
  readAnnotationStatus(passage).then(status => { if (!signal.aborted) paint(status.tags); }, () => {});
  const onChange = ({detail}) => { if (detail?.id === passage.id) paint(detail.tags || []); };
  document.addEventListener(ANNOTATIONS_CHANGED_EVENT,onChange);
  signal.addEventListener("abort",() => document.removeEventListener(ANNOTATIONS_CHANGED_EVENT,onChange),{once:true});
  return strip;
}

// Adds evidence-only controls to a rendered passage: match flag and tags.
export function decoratePassage(article, passage, {hit, terms, signal}) {
  if (hit) article.dataset.readerMatch = "true";
  const tools = article.querySelector(".local-ui-reader-tools");
  const strip = tagStrip(passage,terms,signal);
  if (tools) tools.after(strip); else article.append(strip);
}

// One document-level Tags/Note pair for a source; every note match shares it.
export function documentAnnotations(item, matches, mount) {
  const wrap = document.createElement("section");
  wrap.className = "mira-stack mira-stack--flow local-ui-reader-docnotes mira-reader__notes";
  const slot = document.createElement("div");
  slot.className = "mira-annotation__pair local-ui-reader-docnotes-pair";
  wrap.append(slot);
  mount(item,slot);
  if ((matches || []).some(isNoteMatch)) openNote(wrap);
  return wrap;
}
