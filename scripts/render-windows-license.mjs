#!/usr/bin/env node

import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const config = JSON.parse(await fsp.readFile(path.join(projectRoot, "config/legal.json"), "utf8"));
let terms = await fsp.readFile(path.join(projectRoot, ["private-beta", "public-beta"].includes(config.releaseChannel) ? "legal/BETA-TERMS.md" : "legal/TERMS.md"), "utf8");
terms += `\n\nFirst-party licence (${config.firstPartyLicense})\n\n` + await fsp.readFile(path.join(projectRoot, "LICENSE"), "utf8");
const replacements = {
  "__COMMERCIAL_LEGAL_NAME_REQUIRED__": config.copyrightHolder,
  "__PUBLISHER_ADDRESS_REQUIRED__": config.publisherAddress,
  "__SUPPORT_CONTACT_REQUIRED__": config.supportContact,
  "__GOVERNING_LAW_REQUIRED__": config.governingLaw,
  "__TERMS_EFFECTIVE_DATE_REQUIRED__": config.termsEffectiveDate,
  "__PRODUCT_WEBSITE_REQUIRED__": config.website
};
for (const [placeholder, value] of Object.entries(replacements)) terms = terms.replaceAll(placeholder, String(value || placeholder));
terms = terms
  .replace(/^#{1,6}\s+/gm, "")
  .replace(/\*\*(.*?)\*\*/gs, "$1")
  .replace(/`([^`]+)`/g, "$1")
  .replace(/\[([^\]]+)]\(([^)]+)\)/g, "$1 ($2)");
const escaped = terms
  .replace(/\\/g, "\\\\").replace(/{/g, "\\{").replace(/}/g, "\\}")
  .replace(/[^\x00-\x7f]/g, (character) => `\\u${character.charCodeAt(0)}?`)
  .split(/\r?\n/).map((line) => `${line || " "}\\par`).join("\n");
const output = `{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Segoe UI;}}\\fs18\n${escaped}\n}`;
const destination = path.join(projectRoot, "build/windows-License.rtf");
await fsp.mkdir(path.dirname(destination), { recursive: true });
await fsp.writeFile(destination, output, "utf8");
console.log(destination);
