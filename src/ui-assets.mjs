import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const sourceRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "ui");

// This list is the only browser-source authority.  Browser URLs are names, not
// filesystem paths: callers cannot use this module as a general source server.
export const UI_MODULE_NAMES = Object.freeze([
  "saved-workspace.js",
  "source-panel.js",
  "workspace-nav.js",
  "workspace-reports.js",
  "workspace-search.js",
  "workspace-review-data.js",
  "workspace-threads.js",
  "workspace-visit.js",
  "reader-evidence.js",
  "reader-footer.js",
  "reader-matches.js",
  "reader-paging.js",
  "reader-preview-state.js",
  "reader-preview.js",
  "reader-properties.js",
  "reader-turns.js",
  "report-context.js",
  "report-dashboard-selection.js",
  "report-dashboard.js",
  "report-form-brief.js",
  "report-form-evidence.js",
  "report-form-text.js",
  "report-form.js",
  "report-version.js",
  "report-workflow.js",
  "review-tag-commands.js",
  "review-tag-groups.js",
  "review-tag-menu.js",
  "review-tag-rows.js",
  "review-tag-sections.js",
  "report-passages.js",
  "annotation-hosts.js",
  "annotation-controls.js",
  "annotation-signature.js",
  "annotation-store.js",
  "annotation-tags.js",
  "project-review-data.js",
  "project-review-notes.js",
  "project-review-tags.js",
  "reader-documents.js",
  "reader-pane.js",
  "pane-theme.js",
  "project-review-reports.js",
  "reader-window.js",
  "tooltip-title.js",
  "area-overviews.js",
  "navigation-markup.js",
  "mounted-navigation.js",
  "conversation-model-view.js",
  "turn-observers.js",
  "project-editor.js",
  "thread-settings-view.js",
  "ui-constants.js",
  "api.js",
  "area-files.js",
  "access.js",
  "about.js",
  "attachments.js",
  "bootstrap.js",
  "copy.js",
  "composer.js",
  "colour-picker.js",
  "persona-description.js",
  "reply-actions.js",
  "reply-revisions.js",
  "compatible-providers.js",
  "provider-connect-menu.js",
  "endpoint-editor.js",
  "endpoint-models.js",
  "replacement-picker.js",
  "conference-models.js",
  "discussion.js",
  "speaker-budgets.js",
  "completion-status.js",
  "completion-tool-calls.js",
  "dialogs.js",
  "exports.js",
  "export-controls.js",
  "report-builder.js",
  "report-capture.js",
  "report-storage.js",
  "icons.js",
  "knowledge.js",
  "main.js",
  "menus.js",
  "management-title-menu.js",
  "mcp-permissions.js",
  "model-providers.js",
  "fixed-model-picker.js",
  "model-settings.js",
  "local-provider-row.js",
  "compatible-presets.js",
  "compatible-model-row.js",
  "model-selector.js",
  "model-loading.js",
  "model-review.js",
  "model-menu.js",
  "navigation.js",
  "page-history.js",
  "preferences.js",
  "personas.js",
  "persona-replies.js",
  "persona-files.js",
  "persona-reconnect.js",
  "provider-reconnect.js",
  "persona-priority.js",
  "persona-dots.js",
  "projects.js",
  "reasoning-selector.js",
  "reply-usage.js",
  "response-view.js",
  "mira-css.generated.js",
  "settings-composition.js",
  "settings-persistence.js",
  "project-selection.js", "list-actions.js", "archive-selection.js",
  "project-documents.js",
  "project-thread-list.js", "project-workspace.js",
  "project-add-tab.js", "heading-tag-results.js", "project-add-eligibility.js",
  "settings-navigation.js",
  "settings-shell.js",
  "settings-stock-surfaces.js",
  "shell.js",
  "google-search-setup.js",
  "search-verification.js",
  "draft-navigation-guard.js",
  "control-tooltip.js",
  "control-form.js",
  "control-status.js",
  "control-list.js",
  "control-tab.js",
  "control-notice.js",
  "control-action-menu.js",
  "control-menu-button.js",
  "control-choice.js",
  "control-dropdown.js",
  "control-button.js",
  "control-field.js",
  "control-search.js",
  "control-card.js",
  "control-heading.js",
  "control-dialog.js",
  "style-central.js",
  "sources.js",
  "thread-deletion.js",
  "thread-overview.js",
  "thread-tabs.js",
  "threads.js",
  "vendor-dom.js",
  "role-manager.js",
  "capability-choices.js",
  "chat-import-store.js",
  "report-portability.js",
  "chat-import-select.js",
  "chat-import-rows.js",
  "chat-import-panels.js",
  "chat-import-wizard.js",
  "chat-import-acquire.js",
  "chat-import-backup.js",
  "chat-import.js"
]);

export function uiModulePath(name) {
  if (!UI_MODULE_NAMES.includes(name)) return null;
  const resolved = path.resolve(sourceRoot, name);
  return resolved.startsWith(`${sourceRoot}${path.sep}`) ? resolved : null;
}

export async function readUiModule(name) {
  const modulePath = uiModulePath(name);
  if (!modulePath) return null;
  return fsp.readFile(modulePath, "utf8");
}

export function compositeUiRevision(sources) {
  const digest = crypto.createHash("sha256");
  for (const name of UI_MODULE_NAMES) {
    const source = sources[name];
    if (typeof source !== "string") throw new Error(`Missing allowlisted UI module: ${name}`);
    digest.update(name).update("\0").update(source).update("\0");
  }
  return digest.digest("hex").slice(0, 16);
}

export async function uiCodeRevision() {
  const entries = await Promise.all(UI_MODULE_NAMES.map(async (name) => [name, await readUiModule(name)]));
  return compositeUiRevision(Object.fromEntries(entries));
}
