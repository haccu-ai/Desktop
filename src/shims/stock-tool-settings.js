"use strict";
const extensionIds = new Set();
const relayUrl = id => location.origin + "/_runtime/mcp/" + id;
const relayRow = (id,name,enabled) => ({id,name,displayName:name,enabled,url:relayUrl(id),useProxy:false});
globalThis.__miraIsExtensionRelay = id => extensionIds.has(id);
globalThis.__miraBindExtensionRelays = store => {
  globalThis.__miraExtensionRelays = rows => syncExtensions(store, extensionIds, rows);
};
globalThis.__miraSeedBrowserTools = () => {};
globalThis.__miraConfigureStockTools = function ({ bundledMcpInventory, managedToolNames, managedServerId, productName, ui, stockConfigStorageKey }) {
  try {
    const key = stockConfigStorageKey;
    const rawConfig = localStorage.getItem(key);
    const rawDisabled = localStorage.getItem("LlamaUi.disabledToolKeys");
    const rawAllowed = localStorage.getItem("LlamaUi.alwaysAllowedTools");
    const config = JSON.parse(rawConfig || "{}");
    let servers = JSON.parse(config.mcpServers || "[]");
    const disabled = JSON.parse(rawDisabled || "[]");
    const allowed = JSON.parse(rawAllowed || "[]");
    if (!config || typeof config !== "object" || Array.isArray(config) || !Array.isArray(servers) || !Array.isArray(disabled) || !Array.isArray(allowed)) return false;
    if (![...disabled, ...allowed].every((value) => typeof value === "string")) return false;
    // Rebuild private relays from the application registry on each launch.
    // Stale ports, browser edits or an imported row are never authoritative.
    const relay = /^p[a-f0-9]{16}$/;
    const encoded = globalThis.document?.querySelector?.('meta[name="mira-connections"]')?.content;
    const links = encoded ? JSON.parse(decodeURIComponent(encoded)) : [];
    for (const row of links) if (row.extension && relay.test(row.id)) extensionIds.add(row.id);
    servers = servers.filter(server => !relay.test(server?.id) &&
      !(URL.canParse(server?.url) && /^\/_runtime\/mcp\/p[a-f0-9]{16}$/.test(new URL(server.url).pathname)));
    for (const {id,name,enabled} of links) {
      if (!relay.test(id)) continue;
      servers.push(relayRow(id,name,enabled));
    }
    const runtimeToolServer = {
      id: managedServerId,
      url: `${location.origin}/_runtime/mcp`,
      name: ui("mcp.name", { productName }),
      displayName: ui("mcp.displayName", { productName }),
      transport: "streamable_http",
      useProxy: false
    };
    const managedIndexes = servers.map((server, serverIndex) => server?.id === runtimeToolServer.id ? serverIndex : -1).filter((serverIndex) => serverIndex >= 0);
    if (managedIndexes.length > 1) return false;
    const index = managedIndexes[0] ?? -1;
    if (index >= 0) servers[index] = { ...servers[index], ...runtimeToolServer };
    else servers.push({ ...runtimeToolServer, enabled: true });
    config.mcpServers = JSON.stringify(servers);
    // The stock field remains present in the vendor settings schema, but the
    // suppressed control must never be allowed to mutate a request unseen.
    config.customJson = "";
    delete config.custom;
    config.showMessageStats ??= true;
    config.showThoughtInProgress ??= false;
    // Pi owns the session. The raw vendor slot warm-up is not a chat turn.
    config.preEncodeConversation = false;
    const bundledNames = new Set(bundledMcpInventory?.available ? bundledMcpInventory.names : []);
    const managedKeyPrefix = `mcp-${managedServerId}:`;
    const staleManagedKey = (permissionKey) => permissionKey.startsWith(managedKeyPrefix) && !managedToolNames.has(permissionKey.slice(managedKeyPrefix.length));
    const nextDisabled = disabled.filter((permissionKey) => !staleManagedKey(permissionKey));
    const nextAllowed = allowed.filter((permissionKey) => !staleManagedKey(permissionKey));
    // Use the frozen UI's permission keys. Seed each bundled tool once:
    // Settings > Tools remains the authority after the user's first choice.
    const defaults = [
      ...Array.from(bundledNames, name => `server:${name}`),
      ...Array.from(managedToolNames, name => managedKeyPrefix + name)
    ];

    const recordedKey = "mira-bundled-tool-defaults";
    const recorded = new Set(JSON.parse(localStorage.getItem(recordedKey) || "[]"));
    for (const key of defaults) {
      if (!recorded.has(key) && !nextAllowed.includes(key)) nextAllowed.push(key);
      recorded.add(key);
    }
    const writes = [
      [stockConfigStorageKey, JSON.stringify(config), rawConfig],
      ["LlamaUi.disabledToolKeys", JSON.stringify(nextDisabled), rawDisabled],
      ["LlamaUi.alwaysAllowedTools", JSON.stringify(nextAllowed), rawAllowed],
      [recordedKey, JSON.stringify([...recorded]), localStorage.getItem(recordedKey)]
    ];
    for (const [storageKey, value, previous] of writes) if (value !== previous) localStorage.setItem(storageKey, value);
    // Only the stock module knows its browser inventory. Include conditional
    // definitions and live fallbacks (e.g. get_info belongs to both sources).
    globalThis.__miraSeedBrowserTools = (tools, names, permissions) => {
      delete globalThis.__miraSeedBrowserTools;
      try {
        const browserNames = new Set(tools.browserTools.map(tool => tool.function.name));
        for (const [id, name] of Object.entries(names)) {
          if (id.startsWith("BROWSER_")) browserNames.add(name);
        }
        const fresh = [];
        const previousSize = recorded.size;
        for (const name of browserNames) {
          const key = `browser:${name}`;
          if (recorded.has(key)) continue;
          recorded.add(key);
          if (!nextDisabled.includes(key) && !permissions.hasTool(key)) fresh.push(key);
        }
        if (previousSize === recorded.size) return;
        if (fresh.length) {
          permissions.allowTools(fresh);
          // Stock catches storage errors. Don't mark an unsaved grant as seeded.
          const saved = JSON.parse(localStorage.getItem("LlamaUi.alwaysAllowedTools") || "[]");
          if (!fresh.every(key => saved.includes(key))) return;
        }
        localStorage.setItem(recordedKey, JSON.stringify([...recorded]));
      } catch (error) {
        console.warn("Could not initialise Browser Tools preferences", error);
      }
    };
    return true;
  } catch (error) {
    console.warn(`Could not configure ${productName}'s stock UI integration`, error);
    return false;
  }
};

// Stock uses a single key both for visibility and for always-allow. Only
// visibility follows the original tool across a change to its contract.
// Keep the vendor's reactive set and all ordinary keys intact.
globalThis.__miraDisabledSet = StockSet => {
  const visibility = key => typeof key === "string"
    ? key.replace(/^(mcp-(p[a-f0-9]{16}):mcp__\2__[\w-]+)_[\w-]{16}$/, "visibility:$1")
    : key;
  return new class extends StockSet {
    add(key) { return super.add(visibility(key)); }
    delete(key) { return super.delete(visibility(key)); }
    has(key) { return super.has(visibility(key)); }
  }();
};

// Use the existing reactive store. Never rebuild the user's other servers,
// reset tool permissions, or replay a request during a lifecycle transition.
function syncExtensions(store, active, rows) {
  for (const id of active) {
    if (rows.some(row => row.id === id)) continue;
    if (store.getServers().some(row => row.id === id && row.url === relayUrl(id))) store.removeServer(id);
    active.delete(id);
  }
  for (const {id,name} of rows) {
    if (!/^p[a-f0-9]{16}$/.test(id) || store.getServers().some(row => row.id === id)) continue;
    store.addServer(relayRow(id,name,true));
    active.add(id);
  }
}
