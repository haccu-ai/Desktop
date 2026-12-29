import { headingMarkup } from "./control-heading.js";
import { buildTextField, editorMenuItems, infoButtonMarkup } from "./style-central.js";

// All managed workspaces share the same header. Annotation controls are
// inserted immediately before the settings menu, never by the theme switch.
export function workspaceHeading(uiHtml, {title, titleClass = "", about, helpId, help = "", info, trail = ""}) {
  return `<div class="mira-dialog__header mira-page__heading local-ui-model-heading">
    <div>${trail}<div class="mira-dialog__title-row local-ui-title-line">
      ${headingMarkup("panel", title, {className:titleClass})}${info !== false ? infoButtonMarkup(about, helpId, info) : ""}
      <div class="mira-menubar__end mira-menubar__end--inline local-ui-management-title-menu" hidden>
        <template data-editor-settings="${uiHtml("common.sectionSettings")}"></template>
        <div class="local-ui-sidebar-group-menu" role="menu" hidden>${editorMenuItems(uiHtml)}</div>
      </div>
    </div><p id="${helpId}" class="mira-status__help local-ui-info-text" hidden>${help}</p></div>
  </div>`;
}

export function wireManagementTitleMenu(root, describe, rerender, showAppMessage) {
  const host = root.querySelector(".local-ui-management-title-menu");
  const button = host.querySelector(".local-ui-management-title-menu-button");
  const popup = host.querySelector(".local-ui-sidebar-group-menu");
  const close = () => { popup.hidden = true; button.setAttribute("aria-expanded", "false"); };
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    const open = popup.hidden;
    popup.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
  });
  host.addEventListener("keydown", event => { if (event.key === "Escape") { close(); button.focus(); } });
  root.addEventListener("pointerdown", (event) => { if (!event.target.closest?.(".local-ui-management-title-menu")) close(); });
  popup.querySelector('[data-title-action="rename"]').addEventListener("click", () => {
    close();
    const details = describe();
    const heading = root.querySelector(details.titleSelector);
    if (!details.record || !heading || heading.matches("input")) return;
    const input = buildTextField({variant:"titleRename"});
    input.value = details.record.name || details.record.title;
    heading.replaceWith(input);
    input.focus(); input.select();
    let finished = false;
    const finish = async (save) => {
      if (finished) return;
      finished = true;
      if (save && input.value.trim()) {
        try { await details.onRename(input.value); }
        catch (error) { await showAppMessage(error.message); }
      }
      const restoredHeading = heading.cloneNode(false);
      restoredHeading.textContent = details.record.name || details.record.title;
      input.replaceWith(restoredHeading);
      rerender(details.record.id);
    };
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") { event.preventDefault(); void finish(true); }
      else if (event.key === "Escape") { event.preventDefault(); void finish(false); }
    });
    input.addEventListener("blur", () => void finish(false), { once: true });
  });
  popup.querySelector('[data-title-action="delete"]').addEventListener("click", () => {
    close();
    const details = describe();
    if (details.record) void details.onDelete().catch((error) => showAppMessage(error.message));
  });
}
