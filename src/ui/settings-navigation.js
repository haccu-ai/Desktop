import { mcpServerSvg } from "./icons.js";

function navigationRoots(host) {
  return [...host.children].filter((child) => child.querySelector(":scope > nav") || child.querySelector('a[href="#/settings/agentic"]'));
}
export function syncSettingsNavigation(host, selected, pages, open, ui, setNavigationItemActive) {
  if (!host) return;
  for (const navigationRoot of navigationRoots(host)) {
    const navigation = navigationRoot.querySelector(":scope > nav") || navigationRoot.querySelector("nav") || navigationRoot;
    // Pi owns sampling and reply budgets. The raw llama.cpp controls do not reach the provider.
    const sampling = navigation.querySelector('a[href="#/settings/sampling-penalties"]');
    if (sampling && !sampling.hidden) sampling.hidden = true;
    const transfer = navigation.querySelector('a[href="#/settings/import-export"]');
    const label = transfer?.querySelector("span:last-child") ?? transfer?.lastChild;
    if (label && label.textContent.trim() !== ui("navigation.importExport")) label.textContent = ui("navigation.importExport");
    const agentic = navigation.querySelector('a[href="#/settings/agentic"]');
    if (!agentic) continue;
    const managedItems = [];
    let insertionAnchor = agentic;
    for (const page of pages) {
      let item = navigation.querySelector(`[data-local-ui-injected-settings-navigation="${page.key}"]`);
      if (!item) {
        item = agentic.cloneNode(false);
        item.href = page.route;
        item.dataset.localUiInjectedSettingsNavigation = page.key;
        if (page.navigation.className) item.classList.add(page.navigation.className);
        item.innerHTML = `${page.navigation.icon()}<span>${page.navigation.label()}</span>`;
        item.addEventListener("click", (event) => { event.preventDefault(); open(page.key); });
      }
      if (insertionAnchor.nextElementSibling !== item) insertionAnchor.insertAdjacentElement("afterend", item);
      insertionAnchor = item;
      managedItems.push([page.key, item]);
    }
    if (!navigation.querySelector('a[href="#/mcp-servers"]')) {
      const servers = agentic.cloneNode(false);
      servers.href = "#/mcp-servers";
      servers.classList.remove("mira-nav-row--section");
      const label = document.createElement("span");
      label.textContent = ui("navigation.mcpServers");
      servers.innerHTML = mcpServerSvg();
      servers.append(label);
      setNavigationItemActive(servers, false, true);
      insertionAnchor.after(servers);
    }
    const activeItem = managedItems.find(([key]) => key === selected)?.[1] || null;
    if (activeItem) for (const item of navigation.querySelectorAll('a[href^="#/settings/"]')) setNavigationItemActive(item, item === activeItem, true);
    else {
      for (const [, item] of managedItems) setNavigationItemActive(item, false, true);
      for (const item of navigation.querySelectorAll('a[href^="#/settings/"]')) {
        if (item.hash === location.hash) item.setAttribute("aria-current","page");
        else item.removeAttribute("aria-current");
      }
    }
  }
}
