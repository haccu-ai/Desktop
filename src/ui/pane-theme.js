import { buildButton } from "./control-button.js";
import { iconMarkup } from "./icons.js";

// Three stable choices, independent of which record is currently on screen.
// The global theme still owns the document, native dialogs and shared chrome.
const key = "local-ui-pane-theme-v1";
const modes = ["light","dark"];
const rootMode = () => document.documentElement.classList.contains("dark") ? "dark" : "light";

export function paneThemes(ui, shellBar) {
  let choices = {};
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    for (const id of ["sidebar","centre","reader","companion"]) if (modes.includes(saved?.[id])) choices[id] = saved[id];
  } catch {}
  const save = () => { try { localStorage.setItem(key, JSON.stringify(choices)); } catch {} };
  const controls = new Map();
  function control(id, mode) {
    if (!controls.has(id)) {
      const button = buildButton("",{className:"mira-page__theme mira-page__theme-switch"});
      button.dataset.paneToggle = id;
      button.classList.add("mira-page__theme--"+id);
      button.setAttribute("role","switch");

      button.addEventListener("click", () => {
        if (choices[id] && choices[id] !== rootMode()) delete choices[id];
        else choices[id] = rootMode() === "light" ? "dark" : "light";
        save();
        refresh();
      });
      controls.set(id,button);
    }
    const button = controls.get(id);
    const next = mode === "dark" ? "light" : "dark";
    if (button.dataset.nextMode !== next) {
      const label = ui(next === "light" ? "preferences.paneLight" : "preferences.paneDark");
      button.dataset.nextMode = next;
      button.innerHTML = iconMarkup(mode,{className:"mira-page__theme-switch__thumb"});
      button.dataset.localUiFloatingItem = label;
      button.setAttribute("aria-label",ui("preferences.theme") + ": " + ui("preferences.themeDark"));
      button.setAttribute("aria-checked",String(mode === "dark"));
    }
    return button;
  }

  function apply(id, roots) {
    const mode = choices[id];
    for (const root of roots) {
      if (!root) continue;
      for (const scheme of modes) root.classList.toggle("mira-page--"+scheme,mode === scheme);
    }
    return control(id, mode || rootMode());
  }

  function filePaneSlot() {
    let slot = shellBar.querySelector("#local-ui-file-pane-controls");
    if (!slot) {
      slot = document.createElement("div");
      slot.id = "local-ui-file-pane-controls";
      slot.className = "mira-menubar__pane-controls";
      shellBar.append(slot);
    }
    return slot;
  }

  // The vendor owns the navigation state and the original button's event handler.
  const leading = document.createElement("div");
  leading.className = "mira-menubar__leading";
  shellBar.prepend(leading);
  const navigation = buildButton("",{variant:"icon",className:"mira-menubar__navigation"});
  navigation.addEventListener("click",()=>document.querySelector("#mira-sidebar .local-ui-sidebar-navigation-button")?.click());

  function refresh() {
    const slot = filePaneSlot();
    const aside = document.querySelector("#mira-sidebar");
    const original = aside?.querySelector(".local-ui-sidebar-navigation-button");
    if (original && !original.hidden) {
      original.hidden = true;
    }
    navigation.hidden = !original;
    const state = original?.dataset.localUiSidebarState;
    if (state && state !== navigation.dataset.navigation) {
      navigation.dataset.navigation = state;
      navigation.setAttribute("aria-label",original.getAttribute("aria-label"));
      navigation.dataset.localUiFloatingItem = original.getAttribute("aria-label");
      navigation.innerHTML = iconMarkup(state === "expanded" ? "collapseSidebar" : "expandSidebar",{size:"toolbar"});
    }
    const left = apply("sidebar",[aside]);

    const reader = document.getElementById("local-ui-reader-pane");
    const right = apply("reader",[reader]);
    right.hidden = !reader || reader.hidden;
    const collapse = document.getElementById("local-ui-reader-toggle");

    const companion=document.querySelector("[data-reader-companion]");
    const extraToggle=companion && document.querySelector("[data-reader-companion-toggle]");
    const extraTheme=companion && apply("companion",[companion]);
    if(extraTheme)extraTheme.hidden=companion.hidden;
    else controls.get("companion")?.remove();

    const pages = document.querySelectorAll(".mira-page:not(.mira-page--reader),.mira-page__layer:has(>.mira-page--settings,>.local-ui-mcp-page),.mira-page__chat-scroll");
    const centre = apply("centre",pages);

    const focused = document.activeElement;
    const collapsed = state === "collapsed";
    if (collapsed && navigation.parentElement !== leading) leading.append(navigation);
    const wanted = [left,!collapsed && navigation,centre,right,collapse,extraTheme,extraToggle].filter(Boolean);
    wanted.forEach((node,index) => { if (slot.children[index] !== node) slot.insertBefore(node,slot.children[index] || null); });
    if (focused && focused !== document.activeElement && focused.isConnected) focused.focus({preventScroll:true});

  }
  window.addEventListener("mira-reading-layout",refresh);
  window.addEventListener("mira-theme-reset", () => { choices = {}; save(); refresh(); });
  new MutationObserver(refresh).observe(document.documentElement,{attributes:true,attributeFilter:["class"]});
  return refresh;
}
