#!/usr/bin/env node

import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const defaultProjectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function requiredSingleLine(value, field) {
  const text = String(value || "").trim();
  if (!text || /[\r\n]/.test(text)) throw new Error(`${field} must be a non-empty single line`);
  return text;
}

function regularExpressionLiteral(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function productRevision({ version, releaseLabel, displayVersion }, { version: packageVersion }) {
  const releaseSlug = releaseLabel.toLowerCase();
  const packageMatch = packageVersion.match(new RegExp(`^${regularExpressionLiteral(version)}-${regularExpressionLiteral(releaseSlug)}\\.(\\d+)$`, "i"));
  if (!packageMatch) throw new Error(`release version must match ${version}-${releaseSlug}.N`);
  const releaseIteration = Number(packageMatch[1]);
  if (!Number.isSafeInteger(releaseIteration) || releaseIteration < 1) throw new Error("package release iteration must be a positive integer");

  if (displayVersion !== undefined && displayVersion !== `v${version}.${releaseIteration}b`) throw new Error("Display version does not match the beta revision");
  return { releaseIteration, revisionVersion: `${version}-r${releaseIteration}` };
}

export function deriveProductMetadata({ product, packageMetadata, legal }) {
  const name = requiredSingleLine(product?.name, "config/product.json name");
  const version = requiredSingleLine(product?.version, "config/product.json version");
  const releaseLabel = requiredSingleLine(product?.releaseLabel, "config/product.json releaseLabel");
  const packageId = requiredSingleLine(packageMetadata?.name, "package.json name");
  // package.json/lock are immutable accepted Pi build inputs; the public
  // application release is the existing legal/product metadata, not an npm release.
  const packageVersion = requiredSingleLine(legal?.version, "config/legal.json version");
  const copyrightHolder = requiredSingleLine(legal?.copyrightHolder, "config/legal.json copyrightHolder");

  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("config/product.json version must use major.minor.patch");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(releaseLabel)) throw new Error("config/product.json releaseLabel is not package-safe");
  if (!/^[a-z0-9][a-z0-9-]*$/.test(packageId)) throw new Error("package.json name is not a neutral Debian package identifier");

  const {releaseIteration, revisionVersion} = productRevision(product, legal);
  const releaseSlug = releaseLabel.toLowerCase();
  const [major, minor, patch] = version.split(".").map(Number);
  const build = patch * 1000 + releaseIteration;
  if (major > 255 || minor > 255 || releaseIteration > 999 || build > 65535) {
    throw new Error("Release exceeds the supported Windows Installer version range");
  }
  const msiVersion = `${major}.${minor}.${build}`;
  const displayVersion = requiredSingleLine(product.displayVersion ?? releaseLabel, "config/product.json displayVersion");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(displayVersion)) throw new Error("Invalid display version");
  const displayName = `${name} ${displayVersion}`;
  if (legal?.version !== packageVersion) throw new Error("config/legal.json version contains surrounding whitespace");

  const compactName = name.replace(/[^A-Za-z0-9]+/g, "");
  if (!compactName) throw new Error("config/product.json name cannot form an artifact name");
  const releaseTitle = `${releaseSlug.slice(0, 1).toUpperCase()}${releaseSlug.slice(1)}`;
  const debVersion = `${version}~${releaseSlug}${releaseIteration}`;

  return Object.freeze({
    name,
    version,
    releaseLabel,
    releaseSlug,
    releaseTitle,
    releaseIteration,
    displayName,
    displayVersion,
    revisionVersion,
    windowTitle: product.displayVersion ? displayName : `${name} ${revisionVersion} ${releaseLabel}`,
    installDirectoryName: name,
    compactName,
    packageId,
    packageVersion,
    debVersion,
    msiVersion,
    linuxArtifact: `${compactName}_${debVersion}_amd64.deb`,
    windowsArtifact: `${compactName}-${releaseTitle}-${version}-r${releaseIteration}-x64.msi`,
    copyrightHolder
  });
}

// The WSL payload is an internal package. Only the native desktop DEB
// replaces the last private beta series; keep npm and WSL identity intact.
export function linuxControlFields(metadata, desktop) {
  if (!desktop) return {PACKAGE_ID:metadata.packageId, DEB_VERSION:metadata.debVersion, DESKTOP_TRANSITION:""};
  const id = metadata.name.toLowerCase().replace(/ +/g,"-");
  const version = metadata.displayVersion.replace(/^v/, "");
  if (!/^[a-z0-9][a-z0-9-]+$/.test(id) || !/^[0-9]+(?:[.][0-9]+)+b$/.test(version)) {
    throw Error("Invalid desktop package identity");
  }
  return {PACKAGE_ID:id, DEB_VERSION:version,
    DESKTOP_TRANSITION:"Conflicts: mira (<= 0.1.1~beta56)\nReplaces: mira (<= 0.1.1~beta56)\n"};
}

export async function readProductMetadata(projectRoot = defaultProjectRoot) {
  const [product, packageMetadata, legal] = await Promise.all([
    fsp.readFile(path.join(projectRoot, "config/product.json"), "utf8").then(JSON.parse),
    fsp.readFile(path.join(projectRoot, "package.json"), "utf8").then(JSON.parse),
    fsp.readFile(path.join(projectRoot, "config/legal.json"), "utf8").then(JSON.parse)
  ]);
  return deriveProductMetadata({ product, packageMetadata, legal });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const metadata = await readProductMetadata();
  const field = process.argv[2];
  if (!field) process.stdout.write(`${JSON.stringify(metadata, null, 2)}\n`);
  else if (!Object.hasOwn(metadata, field)) {
    console.error(`Unknown product metadata field: ${field}`);
    process.exitCode = 2;
  } else process.stdout.write(`${metadata[field]}\n`);
}
