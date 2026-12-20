const managedToolGroups = Object.freeze([
  Object.freeze({ id: "sources", labelKey: "mcp.searchProjectSources", mode: "chat", names: Object.freeze(["search_project_sources"]) }),
  Object.freeze({ id: "read", labelKey: "mcp.readHostFiles", mode: "ask", names: Object.freeze(["host_list", "host_read", "host_write"]) }),
  Object.freeze({ id: "full", labelKey: "mcp.changeHost", mode: "full", names: Object.freeze(["host_run"]) })
]);
const projectStorageKey = "local-ui-active-project";
const personaStorageKey = "local-ui-active-personas";
const chatTabsStorageKey = "local-ui-chat-tabs-v1";
const storageNoticeKey = "local-ui-storage-notice-v1";
const sourceRemoveConfirmationStorageKey = "local-ui-source-remove-confirmation-disabled-v1";
const stockConfigStorageKey = "LlamaUi.config";

export { projectStorageKey, personaStorageKey, chatTabsStorageKey, storageNoticeKey, sourceRemoveConfirmationStorageKey, stockConfigStorageKey, managedToolGroups };

export function readUiConfiguration() {
  const productText = globalThis.__localUiProduct || Object.freeze({ name: "Local AI" });
  const uiText = globalThis.__localUiText;
  const bundledMcpInventory = globalThis.__localUiBundledMcpInventory;
  const managedToolDefinitions = Array.isArray(globalThis.__localUiManagedTools) ? globalThis.__localUiManagedTools : [];
  const managedToolNames = new Set(managedToolDefinitions.map((definition) => definition?.name || definition?.function?.name).filter(Boolean));
  const managedHostToolNames = new Set([...managedToolNames].filter((name) => name.startsWith("host_")));
  const managedServerId = "local-ui-bundled-tools";
  const productName = productText.name;
  const productWindowTitle = productText.displayVersion ? `${productName} ${productText.displayVersion}` : [productName, productText.version, productText.releaseLabel].filter(Boolean).join(" ");
  return { uiText, managedToolNames, managedHostToolNames, managedServerId, productName, productWindowTitle };
}

export function readStoredObject(key) {
  try { return JSON.parse(localStorage.getItem(key) || "{}"); }
  catch { return {}; }
}
