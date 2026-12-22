import {iconMarkup} from "./icons.js";
import { buildButton } from "./style-central.js";
import { styleActionButton } from "./control-button.js";

function navButton(glyph, label, onClick) {
  const button=buildButton("",{className:"mira-button--icon"});
  button.innerHTML=iconMarkup(glyph,{size:"md"});
  button.setAttribute("aria-label",label);
  button.dataset.localUiTooltip = label;
  button.onclick = onClick;
  return button;
}

// first / previous / n of n / next / last. The caller omits it for one hit.
export function buildMatchNav(total, terms, go) {
  const nav = document.createElement("nav");
  nav.className = "local-ui-reader-matchnav";
  nav.setAttribute("aria-label",terms.length ? "Matches for " + terms.join(", ") : "Matches");
  const position = document.createElement("span");
  position.className = "mira-heading__meta";
  position.setAttribute("aria-live","polite");
  let at = 0;
  const first = navButton("firstMatch","First match",() => go(0));
  const previous = navButton("previousMatch","Previous match",() => go(at-1));
  const next = navButton("nextMatch","Next match",() => go(at+1));
  const last = navButton("lastMatch","Last match",() => go(total-1));
  nav.append(first,previous,position,next,last);
  function set(index) {
    at = index;
    position.textContent = (index+1) + "/" + total;
    first.disabled = previous.disabled = index <= 0;
    next.disabled = last.disabled = index >= total-1;
  }
  set(0);
  return {element:nav,set};
}

// Selection count and actions at the start, match navigation centred.
export function buildEvidenceFooter(footer, {count, build, shareItems, rows, hits, terms, go}) {
  footer.classList.add("local-ui-reader-footer--evidence");
  const selection = document.createElement("div");
  selection.className = "mira-stack mira-stack--flow local-ui-reader-footer__selection";
  selection.append(count);
  let share = null;
  if (typeof shareItems === "function") {
    share = buildButton("Save/Share",{type:null,variant:"action"});
    share.onclick = () => { const chosen = rows(); if (chosen.length) shareItems(chosen); };
    selection.append(share);
  }
  if (build) selection.append(build);
  const nav = hits.length > 1 ? buildMatchNav(hits.length,terms,go) : null;
  const centre = document.createElement("div");
  centre.className = "local-ui-reader-footer__centre";
  if (nav) centre.append(nav.element);
  footer.append(selection,centre);
  return {share,nav};
}
