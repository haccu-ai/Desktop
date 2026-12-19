import { buildButton, styleActionButton } from "./control-button.js";
import { buildNotice } from "./control-notice.js";
import { styleActionMenuItem } from "./style-central.js";
import { buildHeading, headingMarkup } from "./control-heading.js";
import { buttonMarkup, dropdownItem } from "./style-central.js";
import { storageNoticeKey } from "./ui-constants.js";
// About/legal rendering is deliberately isolated from navigation and domains.
export function createAbout({ api, fetchText, ui, uiHtml, productName, closeManagementPages, recordPage }) {
  const page = document.createElement("section");
  page.className = "mira-page"; page.id = "local-ui-about-page"; page.hidden = true;
  page.innerHTML = `<div class="mira-page__shell local-ui-right-pane-shell local-ui-about-page-shell"><header class="mira-page__heading local-ui-right-pane-header local-ui-about-page-header">${headingMarkup("page")}</header><article class="mira-prose local-ui-about-page-content" tabindex="0"></article></div>`;
  const menu = document.createElement("div");
  menu.className = "local-ui-about-menu";
  menu.innerHTML = `${buttonMarkup(uiHtml("common.about"), {variant:"fileMenu", attributes:{"id":"local-ui-menubar-about","aria-haspopup":"menu","aria-expanded":"false"}})}<div class="local-ui-about-popup" role="menu" hidden></div>`;
  const button = menu.querySelector("#local-ui-menubar-about");
  const popup = menu.querySelector(".local-ui-about-popup");
  button.title = ui("about.tooltip");
  let legalInformation = null;
  const closeMenu = () => { popup.hidden = true; button.setAttribute("aria-expanded", "false"); };
  function appendLegalInline(parent, value) {
    const pattern = /(\*\*[^*]+\*\*|`[^`]+`|<(?:https?:\/\/|\/_runtime\/)[^>]+>)/g;
    let offset = 0;
    for (const match of String(value).matchAll(pattern)) {
      if (match.index > offset) parent.append(document.createTextNode(value.slice(offset, match.index)));
      const token = match[0];
      if (token.startsWith("**")) { const strong = document.createElement("strong"); strong.textContent = token.slice(2, -2); parent.append(strong); }
      else if (token.startsWith("`")) { const code = document.createElement("code"); code.textContent = token.slice(1, -1); parent.append(code); }
      else { const href = token.slice(1, -1); const link = document.createElement("a"); link.href = href; link.textContent = href.startsWith("/_runtime/") ? ui("about.notices") : href; if (href.startsWith("/_runtime/")) link.download = "third-party-notices.txt"; else { link.target = "_blank"; link.rel = "noopener noreferrer"; } parent.append(link); }
      offset = match.index + token.length;
    }
    if (offset < value.length) parent.append(document.createTextNode(value.slice(offset)));
  }
  function appendLegalText(content, text) {
    let list = null; let listKind = "";
    for (const rawLine of String(text).replace(/\r/g, "").split("\n")) {
      const line = rawLine.trim();
      if (!line) { list = null; listKind = ""; continue; }
      const heading = line.match(/^(#{1,4})\s+(.+)$/);
      if (heading) { list = null; listKind = ""; const element = buildHeading(["panel", "section", "subsection"][Math.min(3, heading[1].length) - 1]); appendLegalInline(element, heading[2]); content.append(element); continue; }
      const bullet = line.match(/^[-*]\s+(.+)$/); const numbered = line.match(/^\d+[.)]\s+(.+)$/);
      if (bullet || numbered) { const kind = bullet ? "ul" : "ol"; if (!list || listKind !== kind) { list = document.createElement(kind); listKind = kind; content.append(list); } const item = document.createElement("li"); appendLegalInline(item, (bullet || numbered)[1]); list.append(item); continue; }
      list = null; listKind = ""; const paragraph = document.createElement("p"); appendLegalInline(paragraph, line); content.append(paragraph);
    }
  }
  const renderCombinedLegal = (documents) => {
    const content = page.querySelector(".local-ui-about-page-content"); content.replaceChildren();
    for (const { descriptor, text } of documents) { const section = document.createElement("section"); section.className = "mira-prose__section"; section.id = `local-ui-legal-${descriptor.id}`; const heading = buildHeading("panel"); heading.textContent = descriptor.title; const body = document.createElement("div"); appendLegalText(body, String(text).replace(/^#\s+[^\n]+\n+/, "")); section.append(heading, body); content.append(section); }
  };
  const renderAboutOverview = (legal) => {
    const content = page.querySelector(".local-ui-about-page-content"); content.replaceChildren(); const summary = document.createElement("dl"); summary.className = "mira-prose__summary local-ui-about-summary";
    for (const [label, value] of [[ui("aboutFields.product"), legal.productName], [ui("aboutFields.version"), legal.version], [ui("aboutFields.copyright"), legal.copyright], [ui("aboutFields.release"), legal.releaseChannel === "public-beta" ? ui("aboutFields.publicBeta") : legal.releaseChannel === "private-beta" ? ui("aboutFields.privateBeta") : ui("aboutFields.commercial")]]) { const term = document.createElement("dt"); term.textContent = label; const detail = document.createElement("dd"); detail.textContent = value; summary.append(term, detail); }
    const heading = buildHeading("panel"); heading.textContent = ui("about.localHeading"); const storage = document.createElement("p"); storage.textContent = ui("about.storage", { productName }); const release = document.createElement("p"); release.textContent = legal.releaseNotice || ""; content.append(summary, heading, storage); if (release.textContent) content.append(release);
    const legalAction = styleActionButton(buildButton(ui("about.legal")), "text");
    legalAction.addEventListener("click", () => showPage("legal", ui("about.legal")));
    content.append(legalAction);
  };
  const showPage = async (id, title) => {
    closeMenu(); closeManagementPages(); page.hidden = false; page.querySelector(".local-ui-about-page-header h1").textContent = title;
    recordPage({page:page.id, id, title});
    const content = page.querySelector(".local-ui-about-page-content"); content.textContent = ui("common.loading"); page.scrollTop = 0;
    try { legalInformation ||= await api("/_runtime/legal"); if (id === "overview") renderAboutOverview(legalInformation); else if (id === "legal") renderCombinedLegal(await Promise.all(legalInformation.documents.map(async (descriptor) => { const response = await fetchText(`/_runtime/legal/${descriptor.id}`); if (!response.ok) throw new Error(`${descriptor.title}: HTTP ${response.status}`); return { descriptor, text: await response.text() }; }))); content.focus({ preventScroll: true }); }
    catch (error) { content.textContent = ui("errors.loadPage", { error: error.message }); }
  };
  const loadMenu = async () => {
    if (popup.dataset.loaded === "true") return;
    popup.replaceChildren();
    for (const descriptor of [{ id: "overview", title: ui("about.product", { productName }) }, { id: "legal", title: ui("about.legal") }]) { const item = dropdownItem(descriptor.title, {variant:"action"}); styleActionMenuItem(item); item.addEventListener("click", () => showPage(descriptor.id, descriptor.title)); popup.append(item); }
    popup.dataset.loaded = "true";
  };
  button.addEventListener("click", async () => { const open = popup.hidden; popup.hidden = !open; button.setAttribute("aria-expanded", String(open)); if (open) await loadMenu(); });
  document.addEventListener("pointerdown", (event) => { if (!event.target.closest?.(".local-ui-about-menu")) closeMenu(); });
  function installStorageNotice() {
    if (localStorage.getItem(storageNoticeKey) !== "acknowledged") {
      const notice = buildNotice({id:"local-ui-storage-notice", position:"bottom"});
      notice.setAttribute("aria-label", ui("about.storageAria"));
      notice.innerHTML = `<p><strong>${uiHtml("about.storageNotice")}</strong> ${uiHtml("about.storageDetail", { productName })}</p><div class="mira-dialog-actions">${buttonMarkup(uiHtml("about.learnMore"), {variant:"learnMore"})}${buttonMarkup(uiHtml("about.gotIt"), {variant:"acknowledge"})}</div>`;
      notice.querySelector(".local-ui-notice-more").addEventListener("click", () => showPage("legal", ui("about.legal")));
      notice.querySelector(".local-ui-notice-accept").addEventListener("click", () => { localStorage.setItem(storageNoticeKey, "acknowledged"); notice.remove(); });
      document.body.append(notice);
    }
  }
  return { page, menu, button, popup, closeMenu, showPage, installStorageNotice };
}
