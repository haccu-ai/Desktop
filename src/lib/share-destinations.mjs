// Never accept a desktop path, command or system chooser as a named target.
export const archiveTargetIds = Object.freeze(["email", "whatsapp", "x", "telegram", "discord"]);
export const targetIds = Object.freeze([...archiveTargetIds, "reddit"]);

// Fixed browser handoffs. Never interpolate text, paths or credentials.
const sites = Object.freeze({
  whatsapp: "https://web.whatsapp.com/",
  telegram: "https://web.telegram.org/",
  discord: "https://discord.com/app",
  x: "https://x.com/compose/post",
  reddit: "https://www.reddit.com/submit"
});
// Launch-only desktop app route; it carries no file, path or argument.
export const appTargetIds = Object.freeze(["app-whatsapp", "app-reddit"]);
export const projectArchiveSaveTargets = Object.freeze(["app-whatsapp", "web-whatsapp", "web-x", "web-discord", "web-telegram"]);
export function reportTargets(native) {
  return [...native, ...Object.keys(sites)
    .filter(id => !native.includes(id) && !native.includes("app-" + id)).map(id => "web-" + id)];
}
export function reportSite(id) {
  if (typeof id !== "string" || !id.startsWith("web-")) return;
  const name = id.slice(4);
  if (Object.hasOwn(sites, name)) return sites[name];
}

export function validShareDestinations({destination, destinations, saveAs, email}) {
  if (destinations === undefined && destination === undefined) return true;
  if (email || saveAs) return false;
  if (destinations === undefined) return targetIds.includes(destination);
  // A native chooser is one exclusive handoff. Its advertised apps are metadata only.
  if (Array.isArray(destinations) && destinations.length === 1 && destinations[0] === "sheet")
    return destination === undefined;
  return destination === undefined && Array.isArray(destinations) &&
    destinations.length > 0 && destinations.length <= targetIds.length &&
    Array.from(destinations).every(id => targetIds.includes(id) || appTargetIds.includes(id) || reportSite(id)) &&
    new Set(destinations.map(id => id.replace(/^(?:web|app)-/, ""))).size === destinations.length;
}
