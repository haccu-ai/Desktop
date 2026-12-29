import { iconMarkup } from "./icons.js";
import { buildButton } from "./control-button.js";
// Role-specific classes preserve placement and interaction hooks.
const surfaceClasses = Object.freeze({
  editor: "local-ui-management-title-menu-button",
  group: "local-ui-sidebar-group-menu-button",
  source: "local-ui-source-menu-button",
  sidebar: "local-ui-sidebar-suboption-menu-button",
  card: "local-ui-project-card-menu-button",
  thread: "local-ui-project-thread-menu-button"
});

export function configureMenuButton(button, label) {
  button.classList.remove("mira-menu-trigger");
  button.classList.add("mira-menu-button");
  button.dataset.localUiEllipsisTrigger = "true";
  const glyph = document.createElement("span");
  glyph.className = "mira-menu-button__glyph";
  glyph.setAttribute("aria-hidden", "true");
  glyph.textContent = "⋮";
  button.replaceChildren(glyph);
  button.setAttribute("aria-label", label);
  button.dataset.localUiTooltip = label;
}

export function buildMenuButton({ surface, label }) {
  if (!Object.hasOwn(surfaceClasses, surface)) throw new TypeError("Unknown menu button surface");
  const button = buildButton("", {className:surfaceClasses[surface]});
  if (surface === "group" || surface === "card") button.classList.add("mira-menu-button--title");
  if (surface === "source") button.classList.add("mira-menu-button--compact");
  if (surface === "thread" || surface === "source") button.classList.add("mira-menu-button--row");
  if (surface === "sidebar") button.classList.add("mira-menu-button--on-row-hover");
  if (surface === "editor") button.classList.add("mira-menu-button--gear");
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  if (surface === "editor") {
    button.setAttribute("aria-label", label);
    button.dataset.localUiTooltip = label;
    button.classList.add("mira-tooltip--below-end");
    button.innerHTML = editorGear;
  } else configureMenuButton(button, label);
  return button;
}

const editorGear = iconMarkup("gear", {className:"mira-icon--gear"});

export function mountEditorSettingsButton(editor) {
  const slot = editor.querySelector("template[data-editor-settings]");
  slot.replaceWith(buildMenuButton({surface:"editor", label:slot.dataset.editorSettings}));
}

export function markSavedSettings(button, saved) {
  button.classList.toggle("mira-menu-button--saved", saved);
}
