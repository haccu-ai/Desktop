import { lstat, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicReplaceFile } from "../../lib/atomic-file.mjs";
import { parseAccelerationPreferences, roleStateBytes } from "./preference-state.mjs";
import { parseQualificationRecord } from "./qualification-record.mjs";
import { createHash } from "node:crypto";

const unavailable = () => { throw new Error("MIRA_ACCELERATION_UNAVAILABLE"); };
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const bytes = value => Buffer.isBuffer(value) ? Buffer.from(value) : Buffer.from(value ?? []);

function ordinaryFile(stat, limit) {
  return stat.isFile() && !stat.isSymbolicLink() && stat.size <= limit;
}

export function createAccelerationStore({
  dataRoot,
  qualificationRoot,
  assertIncarnation,
  fsOps = { lstat, mkdir, readFile },
  replace = atomicReplaceFile,
} = {}) {
  if (typeof dataRoot !== "string" || !dataRoot || typeof qualificationRoot !== "string" ||
    !qualificationRoot || typeof assertIncarnation !== "function" ||
    ![fsOps.lstat, fsOps.mkdir, fsOps.readFile, replace].every(value => typeof value === "function")) {
    unavailable();
  }
  const path = join(dataRoot, "mirage", "acceleration.json");

  async function readRegular(file, limit) {
    let stat;
    try { stat = await fsOps.lstat(file); }
    catch (error) { throw error; }
    if (!ordinaryFile(stat, limit)) unavailable();
    const value = bytes(await fsOps.readFile(file));
    if (value.length > limit) unavailable();
    return value;
  }

  async function loadPreferences() {
    assertIncarnation();
    let value;
    try { value = await readRegular(path, 4 * 1024 * 1024); }
    catch (error) {
      if (error?.code === "ENOENT") {
        return Object.freeze({ bytes: null, value: Object.freeze({ v: 1, records: Object.freeze([]) }) });
      }
      throw error?.message === "MIRA_ACCELERATION_UNAVAILABLE" ? error : unavailable();
    }
    assertIncarnation();
    try { return Object.freeze({ bytes: value, value: parseAccelerationPreferences(value) }); }
    catch { unavailable(); }
  }

  async function writePreferences({ expectedBytes, nextBytes } = {}, signal) {
    assertIncarnation();
    if (!(expectedBytes === null || Buffer.isBuffer(expectedBytes)) || !Buffer.isBuffer(nextBytes)) unavailable();
    let canonical;
    try { canonical = roleStateBytes(parseAccelerationPreferences(nextBytes)); }
    catch { unavailable(); }
    if (!canonical.equals(nextBytes)) unavailable();
    const present = await loadPreferences();
    if ((expectedBytes === null) !== (present.bytes === null) ||
      (expectedBytes && !expectedBytes.equals(present.bytes))) {
      throw new Error("MIRAGE_STALE");
    }
    await fsOps.mkdir(join(dataRoot, "mirage"), { recursive: true, mode: 0o700 });
    let effects;
    try { effects = await replace(path, nextBytes, { signal }); }
    catch (error) { throw error; }
    let after;
    try { after = await readRegular(path, 4 * 1024 * 1024); }
    catch (error) { throw Object.assign(error, { atomicFileEffects: effects }); }
    if (!after.equals(nextBytes)) throw Object.assign(new Error("MIRA_ACCELERATION_UNAVAILABLE"), { atomicFileEffects: effects });
    try { assertIncarnation(); } catch (error) { throw Object.assign(error, { atomicFileEffects: effects }); }
    try { return Object.freeze({ effects, bytes: after, value: parseAccelerationPreferences(after) }); }
    catch (error) { throw Object.assign(error, { atomicFileEffects: effects }); }
  }

  async function loadQualifications() {
    assertIncarnation();
    let indexBytes;
    try { indexBytes = await readRegular(join(qualificationRoot, "index.json"), 1024 * 1024); }
    catch { unavailable(); }
    let index;
    try { index = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(indexBytes)); }
    catch { unavailable(); }
    if (!index || Object.getPrototypeOf(index) !== Object.prototype ||
      Object.keys(index).join(",") !== "v,records" || index.v !== 1 || !Array.isArray(index.records)) unavailable();
    const records = [];
    for (const item of index.records) {
      if (!item || Object.getPrototypeOf(item) !== Object.prototype ||
        Object.keys(item).join(",") !== "path,id,sha256" || item.path !== "initial-cpu.json" ||
        !digest(item.id) || !digest(item.sha256)) unavailable();
      const recordBytes = await readRegular(join(qualificationRoot, item.path), 1024 * 1024);
      if (createHash("sha256").update(recordBytes).digest("hex") !== item.sha256) unavailable();
      let record;
      try { record = parseQualificationRecord(recordBytes); }
      catch { unavailable(); }
      if (record.status !== "qualified" || record.id !== item.id) unavailable();
      records.push(record);
    }
    if (new Set(records.map(record => record.id)).size !== records.length) unavailable();
    return Object.freeze(records);
  }

  return Object.freeze({ loadPreferences, writePreferences, loadQualifications });
}
