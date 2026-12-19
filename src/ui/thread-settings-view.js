import { buildStatus } from "./control-status.js";
import { headingMarkup } from "./control-heading.js";
import { buttonMarkup } from "./style-central.js";
export function createThreadSettingsSurface(uiHtml) {
    const threadSettingsPage = document.createElement("section");
    threadSettingsPage.id = "local-ui-thread-settings";
    threadSettingsPage.className = "mira-page local-ui-management-page";
    threadSettingsPage.hidden = true;
    threadSettingsPage.innerHTML = `
      <div class="mira-dialog__body local-ui-project-panel">
        <div class="mira-dialog__header local-ui-model-heading">${headingMarkup("panel", uiHtml("threads.settingsTitle"), {className:"local-ui-thread-settings-title"})}</div>
        <div class="mira-dialog-actions mira-dialog-actions--inline">${buttonMarkup(uiHtml("export.thread"), {variant:"action", attributes:{"data-thread-export":"thread"}})}${buttonMarkup(uiHtml("export.selectMessages"), {variant:"action", attributes:{"data-thread-export":"select"}})}</div>
        <fieldset class="mira-form__group--outlined local-ui-thread-settings-projects"><legend class="local-ui-right-pane-subheading">${uiHtml("threads.projects")}</legend><div></div></fieldset>
        ${buildStatus({tone:"error", className:"local-ui-thread-settings-error"}).outerHTML}
        ${buttonMarkup(uiHtml("threads.saveMemberships"), {variant:"threadSettingsSave"})}
      </div>
    `;
    return threadSettingsPage;
}
