import { join } from "node:path";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, readdir, readlink } from "node:fs/promises";
import { incarnationQuiescenceEvidence } from "../shims/app-vendor-launch.mjs";
import { atomicReplaceFile } from "../lib/atomic-file.mjs";

// ---------------------------------------------------------------------------
// F0-15 — Pi 0.84 -> 1.5 versioned-store admission. This top-level caller
// alone owns the product-specific compatibility decision: it snapshots the
// real dataRoot/pi all-path/type/mode/byte tree, durably seals PREPARED
// before any new Pi writable entry, and durably transitions to
// NEW_RUNTIME_MAY_HAVE_WRITTEN under the same incarnation lease before
// PiRuntimeOwner.start(). S-APP supplies only mechanical quiescence
// evidence; S-DIST remains the selected payload owner. No version policy,
// schema decision or transcript semantics leave this caller, and the store
// bytes are never translated, truncated, shadowed or parsed here.
// ---------------------------------------------------------------------------
const PI_ADMISSION_SCHEMA = "mira-pi-version-admission-v1";
const PI_ADMISSION_STATES = Object.freeze({ PREPARED: "PREPARED", NEW_RUNTIME_MAY_HAVE_WRITTEN: "NEW_RUNTIME_MAY_HAVE_WRITTEN" });
const PI_LEGACY_ARTIFACT_ID = "988c1ab01bb1bbf69c1f6f9dc0bc9658e092e6156b836ff033505fea6a450704";
// The 89b dependency repack changed both Pi identities without changing Pi's version.
const PI_90B_X64 = "7fdaf5549440480c83d0a852c9e8b03a4d4a7d6c64c0e1496ef18188eb4d6db8";
const PI_90B_ARM64 = "58382952dfecda28ad2fd1cc20425b9f4279c07fc6f26a5bc65e0427ac8fce01";
const PI_87B_X64 = "dff60c58639ecca9b8edf02e1066b412ccdee4eb3f7690fac0bc5a63a6503af1";
const PI_87B_ARM64 = "a9c7bac67f62fbf6b701290182babeec790049cadce88451d77d7c09e0c5a470";
const PI_72B_ARTIFACT_ID = "6031205632fea9c70d6c7c9401c70dee979ebbf7fd18ac709f4812560a0b05fe";
const PI_78B_ARTIFACT_ID = "cc20f03f7989013210a4b518be8d29a97c55348b4f9dae23c5de4597a4a05c29";
const PI_PREVIOUS_ARTIFACT_ID = "896a9dd2b616c12a7270aee66a16b9af3cbe11c19b2788a0b74710308d8ca336";
const PI_1_10_ORIGINAL_ID = "6f331b758ba1a64be76ff017d322e3935ebb228148eedb020ebef2b8640d0fa0";
const PI_1_8_ARTIFACT_ID = "36920c6a221034ac9555808c20dd136970b404e6f0431de96f041f7fbf95a39b";
const PI_1_5_ARTIFACT_ID = "357913de808c8d1d148ac89889e234932ff1141dfddecc8c28b3dde53d70e558";
const PI_HEX64 = /^[0-9a-f]{64}$/;
const piAdmissionPath = (dataRoot) => join(dataRoot, "pi-version-admission.json");
const admissionError = (code) => Object.assign(new Error(code), { code });
const streamSha256 = async (path) => {
  const digest = createHash("sha256"); let bytes = 0;
  for await (const chunk of createReadStream(path)) { bytes += chunk.length; digest.update(chunk); }
  return { bytes, sha256: digest.digest("hex") };
};
const sortByName = (a, b) => (a < b ? -1 : 1);
// Complete before-root snapshot: every path, type, mode and file byte of the
// real Pi store. A missing store is the empty tree; an unknown entry type is
// a fail-closed UNKNOWN result, never a silently ignored path.
async function piStoreRootDigest(dataRootPi) {
  const rows = [];
  async function walk(relative) {
    let entries;
    try { entries = await readdir(join(dataRootPi, relative), { withFileTypes: true }); }
    catch (error) { if (error?.code === "ENOENT") return; throw admissionError("MIRA_PI_ADMISSION_TREE_READ_FAILED"); }
    for (const entry of entries.sort((a, b) => sortByName(a.name, b.name))) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      const info = await lstat(join(dataRootPi, path));
      if (info.isSymbolicLink()) rows.push({ path, target: await readlink(join(dataRootPi, path)), type: "symlink" });
      else if (info.isDirectory()) { rows.push({ mode: info.mode & 0o7777, path, type: "dir" }); await walk(path); }
      else if (info.isFile()) { const file = await streamSha256(join(dataRootPi, path)); rows.push({ bytes: file.bytes, mode: info.mode & 0o7777, path, sha256: file.sha256, type: "file" }); }
      else throw admissionError("MIRA_PI_ADMISSION_TREE_UNKNOWN");
    }
  }
  let rootInfo;
  try { rootInfo = await lstat(dataRootPi); }
  catch (error) { if (error?.code === "ENOENT") return createHash("sha256").update(JSON.stringify({ v: 1, rows })).digest("hex"); throw admissionError("MIRA_PI_ADMISSION_TREE_READ_FAILED"); }
  if (!rootInfo.isDirectory()) throw admissionError("MIRA_PI_ADMISSION_TREE_UNKNOWN");
  await walk("");
  return createHash("sha256").update(JSON.stringify({ v: 1, rows })).digest("hex");
}
async function readPiAdmissionRecord(dataRoot) {
  let raw;
  try { raw = await readFile(piAdmissionPath(dataRoot), "utf8"); }
  catch (error) { if (error?.code === "ENOENT") return null; throw admissionError("MIRA_PI_ADMISSION_RECORD_INVALID"); }
  let value;
  try { value = JSON.parse(raw); } catch { throw admissionError("MIRA_PI_ADMISSION_RECORD_INVALID"); }
  if (!value || typeof value !== "object" || Array.isArray(value)
    || value.schema !== PI_ADMISSION_SCHEMA
    || (value.state !== PI_ADMISSION_STATES.PREPARED && value.state !== PI_ADMISSION_STATES.NEW_RUNTIME_MAY_HAVE_WRITTEN)
    || !PI_HEX64.test(value.beforeRootDigest ?? "") || !PI_HEX64.test(value.oldArtifactId ?? "") || !PI_HEX64.test(value.newArtifactId ?? "")
    || JSON.stringify(Object.keys(value).sort()) !== JSON.stringify(["beforeRootDigest", "newArtifactId", "oldArtifactId", "schema", "state"])) throw admissionError("MIRA_PI_ADMISSION_RECORD_INVALID");
  return value;
}
const sealPiAdmission = async (dataRoot, state, beforeRootDigest, oldArtifactId, newArtifactId, signal) =>
  await atomicReplaceFile(piAdmissionPath(dataRoot), JSON.stringify({ schema: PI_ADMISSION_SCHEMA, state, beforeRootDigest, oldArtifactId, newArtifactId }) + "\n", { signal });
export async function resolvePiStoreAdmission({ dataRoot, verifiedPi, app, signal }) {
  // Current NEW source must honor S-DIST's selected payload. A cached old
  // package is evidence, never authority to downgrade this source/runtime.
  const newId = verifiedPi.artifactId;
  const previousPackages = verifiedPi.component === "pi-runtime-linux-aarch64"
    ? [PI_90B_ARM64, PI_87B_ARM64] : [PI_90B_X64, PI_87B_X64, PI_72B_ARTIFACT_ID];
  const predecessors = [...previousPackages, PI_78B_ARTIFACT_ID, PI_PREVIOUS_ARTIFACT_ID, PI_1_10_ORIGINAL_ID, PI_1_8_ARTIFACT_ID, PI_1_5_ARTIFACT_ID];
  if (newId === PI_LEGACY_ARTIFACT_ID || predecessors.includes(newId)) throw admissionError("MIRA_PI_DOWNGRADE_UNSAFE");
  const quiescence = incarnationQuiescenceEvidence(app);
  if (!quiescence.acquired || quiescence.phase !== "ACTIVE" || !quiescence.ownedWriter || quiescence.dead || quiescence.stopping)
    throw admissionError("MIRA_PI_ADMISSION_NOT_QUIESCENT");
  const record = await readPiAdmissionRecord(dataRoot);
  if (record && record.newArtifactId !== newId && !predecessors.includes(record.newArtifactId)) throw admissionError("MIRA_PI_ADMISSION_RECORD_INVALID");
  if (record?.newArtifactId !== newId || record.state === PI_ADMISSION_STATES.PREPARED) {
    const before = await piStoreRootDigest(join(dataRoot, "pi"));
    const prepared = record?.state === PI_ADMISSION_STATES.PREPARED;
    if (prepared && record.beforeRootDigest !== before) throw admissionError("MIRA_PI_ADMISSION_STORE_CHANGED");
    const previous = prepared ? record.oldArtifactId : record?.newArtifactId ?? PI_PREVIOUS_ARTIFACT_ID;
    if (record?.newArtifactId !== newId) {
      await sealPiAdmission(dataRoot, PI_ADMISSION_STATES.PREPARED, before, previous, newId, signal);
    }
    await sealPiAdmission(dataRoot, PI_ADMISSION_STATES.NEW_RUNTIME_MAY_HAVE_WRITTEN, before, previous, newId, signal);
  }
  return Object.freeze({ legacy: false, selected: verifiedPi, quiescence });
}
