// Pure data policy shared by the backup writer, import/Undo and browser.
// No browser, storage or runtime dependency.
const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);

// A credential may be in a query, fragment, userinfo or opaque transport
// configuration. Omit that connection rather than changing its destination.
function portableServer(server) {
  if (!plain(server) || typeof server.url !== "string" ||
      !/^https?:\/\/[^/?#@\\\s]+(?:\/[^?#\\\s]*)?$/i.test(server.url) ||
      !URL.canParse(server.url)) return null;
  // A local connection relay is meaningful only on the originating install.
  if (/^p[a-f0-9]{16}$/.test(server.id) ||
      /^\/_runtime\/mcp\/p[a-f0-9]{16}$/.test(new URL(server.url).pathname)) return null;
  return Object.fromEntries(Object.entries(server).filter(([key, value]) =>
    key === "enabled" || key === "useProxy" ? typeof value === "boolean" :
      ["url", "id", "name", "displayName", "description"].includes(key) && typeof value === "string"));
}

function cleanConfig(config) {
  delete config.apiKey;
  let servers = config.mcpServers;
  delete config.mcpServers;
  const asText = typeof servers === "string";
  if (asText) { try { servers = JSON.parse(servers); } catch { return; } }
  if (Array.isArray(servers)) servers = servers.map(portableServer).filter(Boolean);
  else if (plain(servers)) servers = Object.fromEntries(Object.entries(servers)
    .map(([name, server]) => [name, portableServer(server)]).filter(([, server]) => server));
  else return;
  config.mcpServers = asText ? JSON.stringify(servers) : servers;
}

export function portableSettings(settings) {
  const copy = structuredClone(settings);
  cleanConfig(copy);
  if (plain(copy.config)) cleanConfig(copy.config);
  return copy;
}

// Only the final, local write can reattach credentials. A private address
// cannot go into Undo, and an incoming ID cannot redirect a local credential.
export function mergeLocalServers(servers, mine, writing) {
  const used = new Set();
  for (const local of mine) {
    if (!plain(local)) continue;
    const safe = portableServer(local);
    if (safe && Object.keys(safe).length === Object.keys(local).length) continue;
    const matches = server => server.url === local.url && server.name === local.name &&
      server.id === local.id && Boolean(server.useProxy) === Boolean(local.useProxy);
    if (local.id && servers.some(server => server.id === local.id && !matches(server))) {
      servers = servers.filter(server => server.id !== local.id || matches(server));
    }
    const index = servers.findIndex(server => !used.has(server) && matches(server));
    const row = writing ? local : safe;
    if (!row) continue;
    if (index < 0) servers.push(row);
    else servers[index] = row;
    used.add(row);
  }
  return servers;
}
