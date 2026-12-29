// The adapter registry. Every source app is one adapter module declaring
// itself here; the wizard, recognition, program search, sign-in and guide
// steps are all built from these declarations, and nothing about a particular
// app is written anywhere else. The registry checks each adapter against the
// contract when the plugin starts and refuses to start on a mismatch.
// The contract is internal to chat-import; it is not a public plugin interface.

// Appendix B's order. An adapter is added here, in its step, and nowhere else.
import ui from "../../../../config/ui-text.json" with {type:"json"};
import * as mira from "./mira.mjs";
import * as claude from "./claude.mjs";

import * as chatgpt from "./chatgpt.mjs";

import * as openwebui from "./openwebui.mjs";
import * as anythingllm from "./anythingllm.mjs";
import { codex, claudeCode } from "./coding.mjs";
export const DELIVERED = Object.freeze([mira, claude, chatgpt, openwebui, anythingllm, codex, claudeCode]);

const ROUTES = ["file", "folder", "local", "site"];
const PROJECT_LINKS = ["export", "guided", "site", "none"];
// What a variant of an input can lack (section 5); each names the fork panel that recovers it, if any.
export const LOSS_KINDS = ["threads", "times", "folderNames", "fileContents", "knowledge", "memory", "projectLinks"];

export class AdapterContractError extends Error {
  constructor(adapter, problem) { super(`chat-import adapter ${adapter}: ${problem}`); this.code = "MIRA_CHAT_IMPORT_ADAPTER_CONTRACT"; }
}

const isText = (value) => typeof value === "string" && value.trim().length > 0;
const isMap = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// An app's own panels (Appendix F) and its steps' links, as string keys and guide targets only.
const LINK_LABELS = ["open", "install", "download", "copy"];
const relativePath = value => isText(value) && !/[\\:\0]/u.test(value) &&
  value.split("/").every(segment => isText(segment) && segment !== "." && segment !== "..");
function checkLocal(local, bad) {
  if (!isMap(local) || !isMap(local.linux) || !isMap(local.windows)) bad("a local route needs local.linux and local.windows");
  for (const platform of ["linux", "windows"]) {
    const spec = local[platform];
    if (!Array.isArray(spec.processes) || !spec.processes.length || !spec.processes.every(name =>
      isText(name) && !/[\\/\0]/u.test(name) && name === name.trim().toLowerCase() && !name.endsWith(".exe")))
      bad("local." + platform + " needs normalized process names");
    if (!relativePath(spec.root) || !relativePath(spec.database) || spec.database.split("/").at(-1) !== spec.name ||
        !Array.isArray(spec.folders) || !spec.folders.every(relativePath) ||
        (spec.config !== undefined && (!relativePath(spec.config) || typeof spec.resolve !== "function")))
      bad("local." + platform + " needs relative chat locations and a database name");
  }
  if (typeof local.accounts !== "function" || typeof local.load !== "function") bad("a local route needs accounts and load");
}

function checkGuide({guide, getExport, menuLabels, routes}, bad) {
  if (!isMap(guide) || ["request", "download", "fork", "map", "firstStep", "copy"].some((name) => guide[name] !== undefined && !isText(guide[name]))) bad("guide panels must be string keys");
  if (guide.site && !routes.includes("site")) bad("a site guide needs the site route");
  if (guide.discover && !routes.includes("local")) bad("a discovery guide needs the local route");
  if ((guide.map !== undefined || guide.mapSteps !== undefined) && !(isText(guide.map) && Array.isArray(guide.mapSteps) && guide.mapSteps.length && guide.mapSteps.every(isText))) bad("a guide map needs its steps");
  const steps = new Set([...getExport.steps, ...(guide.mapSteps ?? []), ...(guide.firstStep ? [guide.firstStep] : [])]);
  const text = key => key.split(".").reduce((row, part) => row?.[part], ui.chatImport);
  if ([guide.request, guide.download, guide.fork, guide.map].some(key => key !== undefined && !isText(text(key)?.title)))
    bad("a guide needs declared panels in chatImport");
  if (!getExport.steps.length || !isText(guide.request) || ![...steps].every(key => isText(text(key)))) bad("a guide needs declared steps in chatImport");
  if (guide.copy && !isText(ui.chatImportInstructions[guide.copy])) bad("a guide needs its copy instructions");
  const labels = Object.values(menuLabels);
  if (!labels.length || !labels.every(label => getExport.steps.some(step => text(step).includes(label))))
    bad("menuLabels must match the guide's export steps");
  if (!isMap(guide.links) || Object.keys(guide.links).some(key => !steps.has(key)) || Object.values(guide.links).some((link) => !isMap(link) || !LINK_LABELS.includes(link.label) || (link.label === "copy" ? !isText(guide.copy) : !isText(link.target)))) bad("guide links need a known label and a target");
}

export function checkAdapter(adapter) {
  const label = isMap(adapter?.manifest) && isText(adapter.manifest.id) ? adapter.manifest.id : "(unnamed)";
  const bad = (problem) => { throw new AdapterContractError(label, problem); };
  if (!isMap(adapter) || !isMap(adapter.manifest)) bad("has no manifest");
  const { manifest } = adapter;
  if (!/^[a-z][a-z0-9]*$/.test(manifest.id ?? "")) bad("id must be lower-case letters and digits");
  if (!isText(manifest.label)) bad("needs a label");
  if (!Number.isInteger(manifest.order) || manifest.order < 1) bad("needs a positive whole order");
  if (!Array.isArray(manifest.routes) || !manifest.routes.length || manifest.routes.some((route) => !ROUTES.includes(route)) ||
      new Set(manifest.routes).size !== manifest.routes.length) bad("routes must be a non-empty list of file, folder, local or site");
  if (!PROJECT_LINKS.includes(manifest.projects)) bad("projects must be export, guided, site or none");
  if (!isMap(manifest.getExport) || !Array.isArray(manifest.getExport.steps) || manifest.getExport.steps.some((key) => !isText(key)) || typeof manifest.getExport.later !== "boolean") bad("getExport needs steps (string keys) and later");
  if (!isMap(manifest.menuLabels) || Object.values(manifest.menuLabels).some((value) => !isText(value))) bad("menuLabels must be a map of the app's own labels");
  if (!isMap(manifest.losses) || Object.entries(manifest.losses).some(([kind, loss]) => !LOSS_KINDS.includes(kind) || !isMap(loss) || !(loss.panel === null || isText(loss.panel)))) bad("losses must name a known kind and the panel that recovers it, or null");
  if (manifest.projects === "site" && !manifest.routes.includes("site")) bad("site projects need a site route");
  if (manifest.projects === "guided" && !manifest.guide?.map) bad("guided projects need a map panel");
  if (manifest.guide !== undefined) {
    checkGuide(manifest, bad);
    if (manifest.guide.discover && typeof adapter.local?.summary !== "function") bad("a discovery guide needs a local summary");
  }
  if (!isText(manifest.version)) bad("needs a version");
  if (typeof adapter.recognise !== "function" || typeof adapter.read !== "function") bad("needs recognise and read");
  if (manifest.routes.includes("local")) checkLocal(adapter.local, bad);
  else if (adapter.local) bad("local capability needs the local route");
  if (adapter.site && !manifest.routes.includes("site")) bad("site capability needs the site route");
  if (manifest.routes.includes("site") && !(isMap(adapter.site) && ["probe", "signIn", "fetch"].every((name) => typeof adapter.site[name] === "function"))) bad("a site route needs probe, signIn and fetch");
  return adapter;
}

// A registry over the given adapters (a test may pass its own), in their order.
export function createRegistry(adapters = DELIVERED) {
  const list = adapters.map(checkAdapter);
  const ids = new Set(), orders = new Set(), targets = new Map();
  for (const { manifest } of list) {
    if (ids.has(manifest.id)) throw new AdapterContractError(manifest.id, "id is used twice");
    if (orders.has(manifest.order)) throw new AdapterContractError(manifest.id, "order is used twice");
    ids.add(manifest.id); orders.add(manifest.order);
    for (const link of Object.values(manifest.guide?.links ?? {})) {
      if (link.label === "copy" && !isText(link.target)) continue;
      if (targets.has(link.target) && targets.get(link.target) !== manifest.guide)
        throw new AdapterContractError(manifest.id, "guide target belongs to another adapter");
      targets.set(link.target, manifest.guide);
    }
  }
  list.sort((left, right) => left.manifest.order - right.manifest.order);
  return Object.freeze({
    adapters: Object.freeze(list),
    guideFor: target => targets.get(target) ?? null,
    get: (id) => list.find((adapter) => adapter.manifest.id === id) ?? null,
  });
}
