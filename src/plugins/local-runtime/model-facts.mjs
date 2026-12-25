import { lstat, realpath, readdir, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const split = /^(.*)-(\d{5})-of-(\d{5})\.gguf$/i;
const fail = (code = "PHASE3_CYCLE_A_MODEL_FACTS_INVALID") => { throw new Error(code); };
const regular = async (path) => { const entry = await lstat(path); if (!entry.isFile() || entry.isSymbolicLink()) fail(); return entry; };
const integer = (value, minimum = 0) => Number.isSafeInteger(value) && value >= minimum;

// WSL assigns a new 9p device number in different mount namespaces.
// Only recognise the actual drive mount, never infer it from a pathname alone.
export function windowsDrive(path, dev, mounts) {
  const drive = /^\/mnt\/([a-z])\//.exec(path)?.[1];
  if (!drive || !Number.isSafeInteger(dev) || dev < 0 || dev > 0xfffff0ff || (dev & 0xfff00)) return;
  const minor = (dev & 255) + ((dev >>> 20) * 256);
  for (const line of mounts.split("\n")) {
    const fields = line.split(" "), sep = fields.indexOf("-");
    if (fields[2] === "0:"+minor && fields[3] === "/" && fields[4] === "/mnt/"+drive &&
        sep >= 6 && fields[sep+1] === "9p" && fields[sep+2] === drive.toUpperCase()+":\\134" &&
        fields[sep+3]?.split(",").some(option => option.startsWith("aname=drvfs;"))) return drive;
  }
}

async function driveFacts(members) {
  if (!members.some(path => /^\/mnt\/[a-z]\//.test(path))) return "";
  return readFile("/proc/self/mountinfo","utf8").catch(() => "");
}

export async function inspectCycleAModel(selectedPath, { runFacts, signal, explicitPick = false } = {}) {
  if (typeof runFacts !== "function") fail("PHASE3_CYCLE_A_MODEL_FACTS_HELPER_MISSING");
  const {canonical, members, before} = await modelMembers(selectedPath, explicitPick);
  return inspectMembers({canonical, members, before}, { runFacts, signal });
}

export async function modelMembers(selectedPath, explicitPick = false) {
  const resolved = await realpath(selectedPath);
  // Only a fresh native pick may introduce a new target. Stored paths
  // are already canonical; a link substituted later isn't that model.
  if (!explicitPick && resolved !== selectedPath)
    throw Object.assign(new Error("LOCAL_MODEL_FILE_MISSING"), {code:"ENOENT"});
  const match = split.exec(basename(resolved));
  let members = [resolved];
  let canonical = resolved;
  if (match) {
    const total = Number(match[3]); const index = Number(match[2]);
    if (total < 2 || total > 1024 || index < 1 || index > total) fail();
    const names = new Map((await readdir(dirname(resolved))).map((name) => [name.toLowerCase(), name]));
    members = [];
    for (let part = 1; part <= total; part += 1) {
      const wanted = `${match[1]}-${String(part).padStart(5, "0")}-of-${match[3]}.gguf`;
      const actual = names.get(wanted.toLowerCase()); if (!actual) fail();
      const member = join(dirname(resolved), actual); await regular(member); members.push(member);
    }
    canonical = members[0];
  }
  const beforeStats = await Promise.all(members.map(regular));
  const mounts = await driveFacts(members);
  const before = beforeStats.map((entry, index) => {
    const path = members[index], drive = windowsDrive(path, entry.dev, mounts);
    return Object.freeze({ path, dev: entry.dev, ...(drive ? {drive} : {}),
      ino: entry.ino, size: entry.size, mtimeMs: entry.mtimeMs });
  });
  return { canonical, members, before, changes:beforeStats.map(entry => entry.ctimeMs) };
}

export async function inspectMembers({ canonical, members, before }, { runFacts, signal }) {
  const result = await runFacts(["model", canonical], { signal });
  let facts; try { facts = JSON.parse(result.stdout); } catch { fail(); }
  if (!facts || facts.v !== 1 || typeof facts.description !== "string" || typeof facts.architecture !== "string" || typeof facts.pooling !== "string" || typeof facts.hasDecoder !== "boolean" || typeof facts.hasEncoder !== "boolean" || typeof facts.attentionCausal !== "boolean" || !integer(facts.nativeContext, 1) || !integer(facts.tensorBytes) || !integer(facts.layerCount) || !integer(facts.expertCount)) fail();
  const after = await Promise.all(members.map(regular));
  if (after.some((entry, index) => entry.dev !== before[index].dev || entry.ino !== before[index].ino || entry.size !== before[index].size || entry.mtimeMs !== before[index].mtimeMs)) fail("PHASE3_CYCLE_A_FILE_DRIFT");
  return Object.freeze({ canonicalFile: canonical, members: Object.freeze(before), fileBytes: before.reduce((sum, entry) => sum + entry.size, 0), tensorBytes: facts.tensorBytes, nativeContext: facts.nativeContext, layerCount: facts.layerCount, expertCount: facts.expertCount, architecture: facts.architecture, pooling: facts.pooling, attentionCausal: facts.attentionCausal, hasDecoder: facts.hasDecoder, hasEncoder: facts.hasEncoder, description: facts.description });
}

export async function assertCycleAModelFactsCurrent(facts) {
  if (!facts || !Array.isArray(facts.members)) fail();
  for (const member of facts.members) { const entry = await regular(member.path); if (entry.dev !== member.dev || entry.ino !== member.ino || entry.size !== member.size || entry.mtimeMs !== member.mtimeMs) fail("PHASE3_CYCLE_A_FILE_DRIFT"); }
}
