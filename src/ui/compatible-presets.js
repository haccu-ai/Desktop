export const ENDPOINT_PRESETS = Object.freeze([
  Object.freeze({ id: "openrouter", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", authMode: "api-key" }),
  Object.freeze({ id: "ollama", name: "Ollama", baseUrl: "http://localhost:11434/v1", authMode: "none" })
]);

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function normalizeEndpointUrl(value) {
  let url;
  try { url = new URL(String(value ?? "").trim()); } catch { return ""; }
  const host = LOOPBACK.has(url.hostname) ? "127.0.0.1" : url.hostname;
  return `${url.protocol}//${host}${url.port ? ":" + url.port : ""}${url.pathname.replace(/\/+$/, "")}`;
}

// Each preset adopts at most one saved profile; further profiles at the same address stay in `custom`
// so they remain editable and removable.
export function arrangeEndpoints(profiles, isConnected, presets = ENDPOINT_PRESETS) {
  const claimed = new Set();
  const rows = presets.map(preset => {
    const address = normalizeEndpointUrl(preset.baseUrl);
    const matches = profiles.filter(profile => normalizeEndpointUrl(profile.baseUrl) === address);
    const profile = matches.find(isConnected) ?? matches[0] ?? null;
    if (profile) claimed.add(profile.id);
    return { preset, profile };
  });
  return { presets: rows, custom: profiles.filter(profile => !claimed.has(profile.id)) };
}
