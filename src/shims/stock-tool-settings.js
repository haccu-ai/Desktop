"use strict";
globalThis.__miraConfigureStockTools = function ({ bundledMcpInventory, managedToolNames, managedServerId, productName, ui, stockConfigStorageKey }) {
  try {
    const key = stockConfigStorageKey;
    const rawConfig = localStorage.getItem(key);
    const rawDisabled = localStorage.getItem("LlamaUi.disabledToolKeys");
    const rawAllowed = localStorage.getItem("LlamaUi.alwaysAllowedTools");
    const config = JSON.parse(rawConfig || "{}");
    const servers = JSON.parse(config.mcpServers || "[]");
    const disabled = JSON.parse(rawDisabled || "[]");
    const allowed = JSON.parse(rawAllowed || "[]");
    if (!config || typeof config !== "object" || Array.isArray(config) || !Array.isArray(servers) || !Array.isArray(disabled) || !Array.isArray(allowed)) return false;
    if (![...disabled, ...allowed].every((value) => typeof value === "string")) return false;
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
    return true;
  } catch (error) {
    console.warn(`Could not configure ${productName}'s stock UI integration`, error);
    return false;
  }
};
