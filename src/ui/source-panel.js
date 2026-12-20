import { fileDropMarkup } from "./control-field.js";
import { buildList, prependBulkChoice } from "./control-list.js";
import { buildStatus } from "./control-status.js";
import { headingMarkup } from "./control-heading.js";
import { infoButtonMarkup } from "./style-central.js";

// One source surface for every owner kind (libraries, portfolios, personas).
// Callers supply the owner endpoint; the gateway stays authoritative.
export function sourcePanelMarkup({ prefix, ui, uiHtml, help = null, helpLabel = "" }) {
  const helpId = `local-ui-${prefix}-sources-help`;
  return `<section class="mira-form__group--plain local-ui-${prefix}-sources" hidden><div class="mira-dialog__title-row local-ui-title-line">${headingMarkup("section", uiHtml("sources.heading"), {className:"local-ui-right-pane-subheading"})}${help ? infoButtonMarkup(helpLabel, helpId) : ""}</div>${help ? `<p id="${helpId}" class="mira-status__help local-ui-info-text" hidden>${help}</p>` : ""}${fileDropMarkup(ui("sources.drag"), ui("sources.browse"))}${buildStatus({className:`local-ui-${prefix}-source-status`, collapse:true, tag:"div"}).outerHTML}${buildList({className:(prefix === "knowledge" ? "local-ui-knowledge-source-list" : "local-ui-persona-source-list")+" local-ui-pane-list", scroll:"short"}).outerHTML}</section>`;
}

export function createSourcePanel({ sources, api, ui, root, prefix, endpoint, isVisible, loadingHtml }) {
  const status = root.querySelector(`.local-ui-${prefix}-source-status`);
  const list = root.querySelector(`.local-ui-${prefix}-source-list`);
  const poller = sources.createPoller({ list, isVisible, loadingHtml, endpoint });
  let staged = [], inputs = new Map();
  const renderStaged = () => {
    const previous = inputs;
    inputs = new Map();
    list.replaceChildren(...staged.map(file => {
      const row = sources.createStagedRow(file, previous.get(file)?.checked ?? true);
      inputs.set(file, row.querySelector('input[type="checkbox"]'));
      return row;
    }));
    prependBulkChoice(list);
  };
  const stage = files => {
    const byName = new Map(staged.map(file => [file.name, file]));
    for (const file of files) byName.set(file.name, file);
    staged = [...byName.values()];
    renderStaged();
  };
  // Bind the exact checked files before creation. A later draft must never supply them.
  let generation = 0;
  const capture = () => {
    const key = generation;
    return { files: staged.filter(file => inputs.get(file)?.checked), current: () => key === generation };
  };
  async function flush(url, batch) {
    const failures = [];
    for (const file of batch.files) {
      try { await send(url, file); }
      catch (reason) { failures.push(file.name + ": " + reason.message); }
    }
    return failures.length ? ui("errors.addSource", {error: failures.join("\n")}) : "";
  }
  const send = async (url,file) => api(`${url}?name=${encodeURIComponent(file.name)}`, {
    method:"POST", headers:{"content-type":file.type || "application/octet-stream"}, body:await file.arrayBuffer()
  });
  async function upload(files) {
    const url = endpoint();
    if (!url) return stage(files);
    const sameOwner = () => url === endpoint();
    const section = root.querySelector(`.local-ui-${prefix}-sources`);
    try {
      for (const file of files) {
        if (sameOwner()) status.textContent = ui("sources.adding", { fileName: file.name });
        await send(url, file);
      }
      if (!sameOwner()) return;
      status.textContent = ui("sources.added", { count: files.length, noun: files.length === 1 ? ui("messages.file") : ui("messages.files") });
      if (!section.hidden) await poller.refresh();
    } catch (error) { if (sameOwner()) status.textContent = error.message; }
  }
  sources.wireDrop(root.querySelector(".local-ui-source-drop"), upload);
  const reset = () => { generation++; poller.invalidate(); status.textContent = ""; staged = []; inputs = new Map(); list.replaceChildren(); };
  return Object.freeze({ refresh: poller.refresh, invalidate: poller.invalidate, reset, capture, flush, staged: () => [...staged] });
}
