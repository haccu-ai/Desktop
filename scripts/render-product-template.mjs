#!/usr/bin/env node

import fsp from "node:fs/promises";
import path from "node:path";
import { readProductMetadata } from "./product-metadata.mjs";

const [templateArgument, outputArgument, ...definitionArguments] = process.argv.slice(2);
if (!templateArgument || !outputArgument) {
  console.error("Usage: render-product-template.mjs TEMPLATE OUTPUT [NAME=VALUE ...]");
  process.exit(2);
}

const metadata = await readProductMetadata();
const replacements = {
  DESKTOP_TRANSITION: "",
  PACKAGE_ID: metadata.packageId,
  PACKAGE_VERSION: metadata.packageVersion,
  PRODUCT_NAME: metadata.name,
  PRODUCT_DISPLAY_NAME: metadata.displayName,
  PRODUCT_WINDOW_TITLE: metadata.windowTitle,
  PRODUCT_VERSION: metadata.revisionVersion,
  RELEASE_LABEL: metadata.releaseLabel,
  RELEASE_LABEL_LOWER: metadata.releaseSlug,
  DEB_VERSION: metadata.debVersion,
  COPYRIGHT_HOLDER: metadata.copyrightHolder
};

for (const definition of definitionArguments) {
  const separator = definition.indexOf("=");
  if (separator < 1) throw new Error(`Invalid template definition: ${definition}`);
  replacements[definition.slice(0, separator)] = definition.slice(separator + 1);
}

const templatePath = path.resolve(templateArgument);
const outputPath = path.resolve(outputArgument);
const template = await fsp.readFile(templatePath, "utf8");
const rendered = template.replace(/@([A-Z0-9_]+)@/g, (_match, name) => {
  if (!Object.hasOwn(replacements, name)) throw new Error(`No value supplied for @${name}@ in ${templatePath}`);
  return replacements[name];
});
if (/@[A-Z0-9_]+@/.test(rendered)) throw new Error(`Unresolved product template token in ${templatePath}`);
await fsp.mkdir(path.dirname(outputPath), { recursive: true });
await fsp.writeFile(outputPath, rendered, "utf8");
