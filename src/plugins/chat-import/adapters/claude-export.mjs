// Claude's export manifest and files (D18, A23, O11). The manifest is one small
// JSON file listing single-use links to the export's files; Claude's site
// refuses those links to a program, so the owner downloads each by clicking.
// This module recognises the manifest by its content, describes its files
// without their links, opens one link only on the owner's click, makes the one
// check of the Downloads folder. It never modifies the originals.
import { createReader } from "../reader.mjs";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const isMap = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
export const CATEGORIES = Object.freeze(["light_metadata", "projects", "memories", "frames", "conversations"]);
const LINK = /^https:\/\/claude\.ai\/export\/[A-Za-z0-9_-]+\/download\/[A-Za-z0-9._~-]+$/u;
const LIFETIME = 24 * 60 * 60 * 1000;
// What each category's zip holds (A12, A23), so a zip is matched by its content.
const HOLDS = Object.freeze({
  light_metadata: (names) => names.includes("users.json"),
  projects: (names) => names.some((name) => /^projects\/[^/]+\.json$/u.test(name)),
  memories: (names) => names.some((name) => /^memories\/[^/]+\.json$/u.test(name)),
  frames: (names) => names.includes("artifacts/artifacts.json"),
  conversations: (names) => names.includes("conversations.json"),
});

export const isChat = (value) => isMap(value) && typeof value.uuid === "string" && Array.isArray(value.chat_messages);
export const isProject = (value) => isMap(value) && typeof value.uuid === "string" && typeof value.name === "string" && "prompt_template" in value && Array.isArray(value.docs);
export const isMemories = (value) => isMap(value) && typeof value.account_uuid === "string" && Array.isArray(value.memory_files);
export const isAccount = value => isMap(value) && "email_address" in value && "uuid" in value;

const entryOk = (entry) => isMap(entry) && CATEGORIES.includes(entry.category) && Number.isInteger(entry.batch_index) && Number.isInteger(entry.part)
  && typeof entry.filename === "string" && entry.filename.length > 0 && typeof entry.export_url === "string" && LINK.test(entry.export_url);
export function isManifest(value) {
  return isMap(value) && typeof value.version === "string" && Number.isFinite(Date.parse(value.created_at ?? "")) && Number.isInteger(value.total_files)
    && Array.isArray(value.data_files) && value.data_files.length > 0 && value.data_files.length === value.total_files && value.data_files.every(entryOk)
    && new Set(value.data_files.map((row) => row.batch_index)).size === value.total_files
    && new Set(value.data_files.map((row) => [row.category, row.part].join(":"))).size === value.total_files
    && value.data_files.every((row) => row.batch_index >= 0 && row.part >= 0 && row.part < value.data_files.filter((item) => item.category === row.category).length);
}

// The cards for "Download your Claude export files": no link, ever.
export function cardsOf(manifest, now = Date.now()) {
  if (!isManifest(manifest)) fail("MIRA_CHAT_IMPORT_INPUT");
  const expired = now > Date.parse(manifest.created_at) + LIFETIME;
  const parts = (category) => manifest.data_files.filter((entry) => entry.category === category).length;
  return manifest.data_files.map((entry) => ({ batchIndex: entry.batch_index, category: entry.category, part: entry.part, parts: parts(entry.category), expired }));
}

// One entry's link, for the guide opener only; any other index is refused.
export function linkOf(manifest, batchIndex) {
  if (!isManifest(manifest)) fail("MIRA_CHAT_IMPORT_INPUT");
  const entry = manifest.data_files.find((row) => row.batch_index === batchIndex);
  if (!entry) fail("MIRA_CHAT_IMPORT_INPUT");
  return entry.export_url;
}

// The part a downloaded file's name gives ("conversations-000.zip", "conversations-000 (1).zip"); a category with one part needs none.
const partOf = (name) => { const match = /-(\d{3})(?: \(\d+\))?\.zip$/iu.exec(name); return match ? Number(match[1]) : null; };

// The inventory is local to this click. Missing inventory is not evidence of freshness.
const identity = (s) => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(":");
const infoOf = async (path) => lstat(path).catch(() => null);
async function matches(path, name, entry, unzipper) {
  if (!/\.zip$/iu.test(name) || (partOf(name) !== null && partOf(name) !== entry.part)) return false;
  const prefix = name.replace(/-\d{3}(?: \(\d+\))?\.zip$/iu, "");
  if (CATEGORIES.includes(prefix) && prefix !== entry.category) return false;
  try {
    const names = (await unzipper.Open.file(path)).files.filter((item) => item.type === "File").map((item) => item.path);
    return HOLDS[entry.category](names) && !CATEGORIES.some((kind) => kind !== entry.category && HOLDS[kind](names));
  } catch { return false; }
}
async function digestOf(path, signal) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  return hash.digest("hex");
}
export async function inventory({ importDesktop, signal }) {
  const folder = await importDesktop.downloadsFolder({ signal });
  if (!folder.path) return null;
  const names = await readdir(folder.path).catch(() => null);
  return names && new Set(names.filter((name) => /\.zip$/iu.test(name)));
}
// Slot order and a browser's suggested filename do not identify an export.
export function sameManifest(a, b) {
  if (a.created_at !== b.created_at || a.total_files !== b.total_files) return false;
  const slots = new Map(a.data_files.map(row => [row.batch_index, row]));
  return b.data_files.every(row => {
    const slot = slots.get(row.batch_index);
    return slot?.category === row.category && slot.part === row.part && slot.export_url === row.export_url;
  });
}

export async function checkDownloads({ manifest, importDesktop, resolvePublic, signal, baseline, history = new Set(), slots = new Map() }) {
  const cards = cardsOf(manifest);
  const unzipper = createRequire(import.meta.url)(resolvePublic("unzipper"));
  const folder = await importDesktop.downloadsFolder({ signal });
  // A display-only Downloads hint is not authority to scan that directory.
  // Route unresolved slots to the existing picker, not a false "missing".
  if (!folder.path) return {
    folder, found: [], missing: [], manifestPath: null,
    needsChoice: cards.filter(card => !slots.has(card.batchIndex))
      .map(({batchIndex,category,part}) => ({batchIndex,category,part})),
  };
  const made = Date.parse(manifest.created_at);
  const found = [], missing = [], needsChoice = [], candidates = new Map();
  let manifestPath = null;
  const conflicts = new Set();
  for (const name of await readdir(folder.path).catch(() => [])) {
    signal?.throwIfAborted();
    const path = join(folder.path, name), info = await infoOf(path);
    if (!info?.isFile() || info.mtimeMs <= made - LIFETIME) continue;
    if (/\.json$/iu.test(name) && info.size < 1024 * 1024) {
      try {
        const value = JSON.parse(await readFile(path, "utf8"));
        if (!isManifest(value)) continue;
        if (sameManifest(value, manifest)) manifestPath = path;
        else if (Math.abs(Date.parse(value.created_at) - made) < LIFETIME) {
          for (const other of value.data_files) conflicts.add(other.category + ":" + other.part);
        }
      } catch { /* unrelated */ }
      continue;
    }
    if (info.mtimeMs <= made) continue;
    for (const card of cards) {
      if (slots.has(card.batchIndex) || !await matches(path, name, card, unzipper)) continue;
      if (card.parts > 1 && partOf(name) === null) continue;
      const sha256 = await digestOf(path, signal);
      const list = candidates.get(card.batchIndex) ?? [];
      list.push({ batchIndex: card.batchIndex, path, name, size: info.size, identity: identity(info), sha256 });
      candidates.set(card.batchIndex, list);
      break;
    }
  }
  for (const { batchIndex, category, part } of cards) {
    if (slots.has(batchIndex)) continue;
    const list = candidates.get(batchIndex) ?? [], before = baseline?.get(batchIndex);
    const slot = { batchIndex, category, part };
    if (!list.length) { missing.push(slot); continue; }
    const [file] = list;
    const expected = manifest.data_files.find((item) => item.batch_index === batchIndex).filename;
    if (conflicts.has(category + ":" + part) || list.length !== 1 || !before || before.has(file.name) || history.has(file.sha256)
      || file.name.replace(/ \(\d+\)(?=\.zip$)/iu, "") !== expected) needsChoice.push(slot);
    else found.push(file);
  }
  return { folder, found, missing, needsChoice, manifestPath };
}
// Use the same bounded expansion, checksums and cached entries as the preview.
// Only the category's identifying members establish a slot.
const accountOfPart = new WeakMap();
async function validPart(job, staged, category, resolvePublic, signal) {
  const { entries, refused } = await createReader({ job, resolvePublic }).readFiles([staged], { signal });
  if (refused.length) return false;
  let seen = false;
  for (const entry of entries) {
    if (!entry.member || !HOLDS[category]([entry.path])) continue;
    seen = true;
    signal?.throwIfAborted();
    if (entry.kind === "file" && entry.size > job.limits.jsonBytes) return false;
    let value;
    try { value = await entry.json(); } catch { return false; }
    const account = category === "memories" ? value?.account_uuid : category === "light_metadata" ? value?.uuid : value?.account?.uuid;
    if (typeof account === "string" && account) {
      const identity = account.toLowerCase();
      if (accountOfPart.has(staged) && accountOfPart.get(staged) !== identity) return false;
      accountOfPart.set(staged, identity);
    }
    if (category === "frames") {
      if (!(entry.kind === "json-element" ? isMap(value) : Array.isArray(value?.artifacts) || Array.isArray(value))) return false;
    } else if (category === "conversations" || category === "light_metadata") {
      if (entry.kind === "file" && Array.isArray(value) && !value.length && category === "conversations") continue;
      if (entry.kind !== "json-element" || !(category === "conversations" ? isChat(value) : isAccount(value))) return false;
    } else if (entry.kind !== "json" || !(category === "projects" ? isProject(value) : isMemories(value))) return false;
  }
  return seen;
}
export async function bindDownloads({ manifest, job, slots, checked, signal, resolvePublic, baseline, partial = false }) {
  for (const file of checked.found) {
    const { batchIndex } = file;
    const { category, part } = manifest.data_files.find(row => row.batch_index === batchIndex);
    try {
      if (await bindPart({ job, slots, file, signal, resolvePublic, category })) continue;
    } catch (error) {
      signal?.throwIfAborted();
      if (!["MIRA_CHAT_IMPORT_CHANGED", "ENOENT"].includes(error.code)) throw error;
    }
    checked.needsChoice.push({ batchIndex, category, part });
  }
  // Do not guess an account from the first file. With no unique majority
  // ask for the conflicting parts again, keeping all unrelated slots.
  const counts = new Map();
  for (const staged of slots.values()) {
    const account = accountOfPart.get(staged);
    if (account) counts.set(account, (counts.get(account) ?? 0) + 1);
  }
  if (!partial && counts.size > 1) {
    const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
    for (const {batchIndex,category,part} of cardsOf(manifest)) {
      const staged = slots.get(batchIndex), account = accountOfPart.get(staged);
      if (!account || counts.get(account) * 2 > total) continue;
      await job.removeInput(staged);
      slots.delete(batchIndex);
      checked.needsChoice.push({batchIndex,category,part});
    }
  }
  // A rejected slot cannot lend the original click to a replacement.
  // Missing files may still be downloading; keep their baselines.
  for (const { batchIndex } of checked.needsChoice) baseline?.delete(batchIndex);
  const found = Array.from(slots, ([batchIndex, file]) => ({ batchIndex, name: file.path, size: file.size }));
  return { found, expired: cardsOf(manifest).some(card => card.expired), missing: checked.missing, needsChoice: checked.needsChoice, downloads: checked.folder.display };
}
export async function bindPart({ job, slots, file, signal, resolvePublic, category }) {
  const current = async () => {
    const info = await infoOf(file.path);
    if (!info?.isFile() || identity(info) !== file.identity) fail("MIRA_CHAT_IMPORT_CHANGED");
  };
  await current();
  const staged = await job.addFile(file.name, createReadStream(file.path), { signal });
  try {
    await current();
    if (staged.sha256 !== file.sha256) fail("MIRA_CHAT_IMPORT_CHANGED");
    if (!await validPart(job, staged, category, resolvePublic, signal)) {
      await job.removeInput(staged);
      return false;
    }
    slots.set(file.batchIndex, staged);
    return true;
  } catch (error) { await job.removeInput(staged); throw error; }
}
export async function choosePart({ manifest, batchIndex, job, slots, name, stream, signal, resolvePublic }) {
  const card = cardsOf(manifest).find((item) => item.batchIndex === batchIndex);
  if (!card || slots.has(batchIndex) || (card.parts > 1 && partOf(name) !== card.part)) fail("MIRA_CHAT_IMPORT_INPUT");
  const staged = await job.addFile(name, stream, { signal });
  try {
    if (!await matches(staged.staged, name, card, createRequire(import.meta.url)(resolvePublic("unzipper")))) fail("MIRA_CHAT_IMPORT_INPUT");
    if (!await validPart(job, staged, card.category, resolvePublic, signal)) fail("MIRA_CHAT_IMPORT_INPUT");
    slots.set(batchIndex, staged);
    return { name };
  } catch (error) { await job.removeInput(staged); throw error; }
}

// One job owns these bindings. Inventory, candidate paths and staging identities
// stay inside the adapter. Rebinding a previous pick uses the same check.
export function downloadsFor(manifest) {
  const slots = new Map(), baseline = new Map();
  let last, grant;
  async function release() {
    baseline.clear();
    if (grant) await grant.release?.();
    grant = undefined;
  }
  // No consent by default, including replay/recovery and direct API callers.
  // Returning a display-only folder keeps the established explicit picker.
  async function scope(automatic, desktop, signal) {
    if (automatic !== true) {
      await release();
      return {downloadsFolder:async () => ({display:""})};
    }
    if (!desktop.authoriseDownloads) return desktop;
    grant ??= await desktop.authoriseDownloads({signal});
    return {downloadsFolder:async () => grant};
  }
  return {
    release,
    cards: () => cardsOf(manifest),
    complete: () => slots.size === manifest.total_files,
    completedHashes: () => Array.from(slots.values(), file => file.sha256),
    async open(batchIndex, importDesktop, openGuide, signal, automatic) {
      const link = linkOf(manifest, batchIndex);
      const expired = () => cardsOf(manifest).some(card => card.expired);
      if (expired()) return { opened:false, expired:true };
      const before = await inventory({ importDesktop:await scope(automatic,importDesktop,signal), signal });
      if (expired()) return { opened:false, expired:true };
      const result = await openGuide("claude-link", { link, signal });
      baseline.set(batchIndex, before);
      return result;
    },
    async check({ job, importDesktop, resolvePublic, signal, history, automatic }) {
      const checked = await checkDownloads({ manifest, importDesktop:await scope(automatic,importDesktop,signal), resolvePublic, signal, baseline, history, slots });
      last = await bindDownloads({ manifest, job, slots, checked, signal, resolvePublic, baseline });
      if (slots.size === manifest.total_files) await release();
      return last;
    },
    async choose({ batchIndex, job, name, stream, signal, resolvePublic }) {
      if (!last || ![...last.needsChoice, ...last.missing].some(item => item.batchIndex === batchIndex)) fail("MIRA_CHAT_IMPORT_INPUT");
      await choosePart({ manifest, batchIndex, job, slots, name, stream, signal, resolvePublic });
      const pending = rows => rows.filter(item => !slots.has(item.batchIndex));
      const checked = { found: [], folder: { display: last.downloads }, missing: pending(last.missing), needsChoice: pending(last.needsChoice) };
      // Reconcile all accounts together, not a transient tie while restoring a set of picks.
      last = await bindDownloads({ manifest, job, slots, checked, signal, resolvePublic, baseline, partial: slots.size < manifest.total_files });
      if (slots.size === manifest.total_files) await release();
      return { name, parts: last };
    },
  };
}
