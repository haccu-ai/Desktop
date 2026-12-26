import {iconMarkup} from "./icons.js";
import { buildButton } from "./style-central.js";
import { createSelectionBar } from "./export-controls.js";
import { renderDashboardSelection } from "./report-dashboard.js";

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
  nav.className = "local-ui-reader-matchnav mira-reader__matches";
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

// Use the live toolbar template and state renderer, but never its active-chat store.
let copy;
export function configureReaderDashboard(ui, uiHtml) { copy = {ui, uiHtml}; }

export function buildReaderFooter(footer, {passages, selected, scroll, syncPicks, build, share, hits, terms, go}) {
  const nav = hits.length > 1 ? buildMatchNav(hits.length,terms,go) : null;
  if (nav) footer.append(nav.element);
  if (!copy) return {nav, sync:()=>{}};
  const bar = createSelectionBar(copy.uiHtml);
  const roles = new Map(["user","assistant"].map(role=>[role,passages.filter(p=>p.role===role)]));
  const create = bar.querySelector(".local-ui-export-selected");
  const save = bar.querySelector("[data-share-originals]");
  create.hidden = !build;
  save.hidden = !share;
  const chosen = () => passages.filter(p=>selected.has(p.id));
  create.onclick = () => build?.(chosen());
  save.onclick = () => share?.(chosen());
  function sync() {
    syncPicks();
    const summary = {count:selected.size};
    for (const [role, rows] of roles) {
      const box = bar.querySelector('[data-select="'+role+'"]');
      box.disabled = !rows.length;
      summary[role] = rows.length > 0 && rows.every(p=>selected.has(p.id));
    }
    renderDashboardSelection(bar, summary, copy.ui);
  }
  function preset(role, checked) {
    if (role === "none") selected.clear();
    else for (const p of roles.get(role)) {
      if (checked) selected.set(p.id,p.text); else selected.delete(p.id);
    }
    for (const article of scroll.querySelectorAll("[data-reader-passage]")) {
      article.querySelector(".mira-choice--export input").checked = selected.has(article.dataset.readerPassage);
    }
    sync();
  }
  bar.onchange = ({target}) => preset(target.dataset.select,target.checked);
  bar.querySelector(".local-ui-export-cancel").onclick = () => preset("none");
  footer.append(bar);
  sync();
  return {nav, sync};
}
