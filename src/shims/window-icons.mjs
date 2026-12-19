// Edge app mode can request a favicon before the page's scripts run.
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const png = await readFile(new URL("../branding/title-bar.png", import.meta.url));
const revision = createHash("sha256").update(png).digest("hex").slice(0,16);
export const iconUrl = "/mira-icon-" + revision + ".png";
export const iconLink = `<link rel="icon" type="image/png" sizes="64x64" href="${iconUrl}">`;

// A single-entry ICO can hold the approved PNG directly.
const header = Buffer.alloc(22);
header.writeUInt16LE(1,2); header.writeUInt16LE(1,4);
header[6] = 64; header[7] = 64;
header.writeUInt16LE(1,10); header.writeUInt16LE(32,12);
header.writeUInt32LE(png.length,14); header.writeUInt32LE(22,18);
const ico = Buffer.concat([header,png]);
const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><image width="64" height="64" href="data:image/png;base64,${png.toString("base64")}"/></svg>`);
const icons = new Map([[iconUrl,[png,"image/png"]]]);
for (const suffix of ["","-dark"]) {
  icons.set("/favicon"+suffix+".ico",[ico,"image/x-icon"]);
  icons.set("/favicon"+suffix+".svg",[svg,"image/svg+xml"]);
}
icons.set("/pwa-64x64.png",[png,"image/png"]);
for (const [path,file] of [["apple-touch-icon-180x180.png","app-180"],["pwa-192x192.png","app-192"],
  ["pwa-512x512.png","app-512"],["maskable-icon-512x512.png","app-maskable"]]) {
  icons.set("/"+path,[await readFile(new URL("../branding/"+file+".png", import.meta.url)),"image/png"]);
}

export function windowIconAssets(presentation, product) {
  const assets = new Map(icons);
  const manifest = presentation?.get("/manifest.webmanifest");
  if (manifest) {
    const data = JSON.parse(manifest.body);
    data.short_name = product.name;
    data.name = [product.name, product.displayVersion].filter(Boolean).join(" ");
    data.icons = data.icons.map(icon => ({...icon, src:icon.src+"?mira="+revision}));
    assets.set("/manifest.webmanifest",[Buffer.from(JSON.stringify(data)),"application/manifest+json"]);
  }
  return assets;
}

export function refreshIconPrecache(script, revision) {
  return script.replace(/(url:"([^"]+)",revision:)(?:"[^"]+"|null)/g,(entry,prefix,path) =>
    icons.has("/"+path) || path === "manifest.webmanifest" ? prefix+JSON.stringify(revision) : entry);
}
