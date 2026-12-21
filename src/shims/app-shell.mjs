// R06-B (X03): the app-shell geometry persistence and explicit-exit
// lifecycle owner.  One durable record at <dataRoot>/browser-window.json,
// one serialized write tail, and no second lifecycle owner: the root
// requestStop is scheduled exactly once, only after the HTTP response has
// finished or closed.
import { readCheckedFile } from "../lib/checked-read.mjs";
import { join } from "node:path";
import { lstat, mkdir } from "node:fs/promises";
import { atomicReplaceFile } from "../lib/atomic-file.mjs";

const RECORD_KEYS = "height,updatedAt,width,x,y";
const unavailable = () =>
  Object.assign(new Error("MIRA_APP_SHELL_UNAVAILABLE"), { code: "MIRA_APP_SHELL_UNAVAILABLE", status: 503 });
const invalidGeometry = () =>
  Object.assign(new Error("MIRA_APP_SHELL_GEOMETRY_INVALID"), { code: "MIRA_APP_SHELL_GEOMETRY_INVALID", status: 400 });
// The exact geometry decoder: plain {x,y,width,height} safe integers,
// abs(x)/abs(y) <= 65535, width 640..7680, height 600..4320, no coercion
// and no extra key.
export const decodeGeometry = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (Object.keys(value).sort().join(",") !== "height,width,x,y") return null;
  const { x, y, width, height } = value;
  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || !Number.isSafeInteger(width) || !Number.isSafeInteger(height)) return null;
  if (Math.abs(x) > 65535 || Math.abs(y) > 65535) return null;
  if (width < 640 || width > 7680) return null;
  if (height < 600 || height > 4320) return null;
  return Object.freeze({ x, y, width, height });
};

export function createAppShell({ dataRoot, requestStop = async () => {}, reportFailure = () => {}, now = Date.now, atomicWrite = atomicReplaceFile } = {}) {
  const path = join(dataRoot, "browser-window.json");
  let state = null;
  let retiring = false;
  let uncertain = false;
  let tail = Promise.resolve();
  let exit = null;
  const snapshot = () => Object.freeze({ geometry: state, retiring: retiring || uncertain });
  const sameGeometry = (a, b) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
  // One serialized write tail: tail.then(run,run) semantics — writes never
  // race, share one temp naming scheme through the atomic writer, and a
  // failure does not poison the chain for later callers.
  const enqueue = (run) => {
    const next = tail.then(run, run);
    tail = next.catch(() => {});
    return next;
  };
  async function performWrite(geometry) {
    if (retiring || uncertain) throw unavailable();
    await mkdir(dataRoot, { recursive: true, mode: 0o700 });
    const previous = state ? { ...state } : null;
    const record = { ...geometry, updatedAt: new Date(now()).toISOString() };
    try {
      await atomicWrite(path, `${JSON.stringify(record, null, 2)}\n`);
    } catch (error) {
      const effects = error?.atomicFileEffects;
      if (!effects?.renamed && previous) {
        // Pre-rename failure: restore the prior durable snapshot and keep
        // the state ready.  Only a restore that cannot be confirmed makes
        // the state uncertain.
        let restored = false;
        try {
          await atomicWrite(path, `${JSON.stringify(previous, null, 2)}\n`);
          restored = true;
        } catch (restore) {
          if (restore !== error) reportFailure(restore);
        }
        if (!restored) uncertain = true;
        throw error;
      }
      // Renamed but unconfirmed (readback/directory sync failed): the record
      // may or may not be the new one; block later writes until restart.
      if (effects?.renamed) {
        uncertain = true;
        reportFailure(error);
      }
      throw error;
    }
    state = Object.freeze({ ...record });
    return snapshot();
  }
  return Object.freeze({
    async initialize() {
      let stat;
      try {
        stat = await lstat(path);
      } catch (error) {
        if (error.code !== "ENOENT") {
          uncertain = true;
          reportFailure(error);
        }
        return snapshot();
      }
      // A malformed, nonregular or symlink state becomes unavailable without
      // overwrite: the writer never replaces an identity it cannot confirm.
      if (!stat.isFile() || stat.isSymbolicLink()) {
        uncertain = true;
        reportFailure(new Error("MIRA_APP_SHELL_STATE_NOT_REGULAR"));
        return snapshot();
      }
      let text;
      try {
        text = await readCheckedFile(path, stat, "utf8");
      } catch (error) {
        uncertain = true;
        reportFailure(error);
        return snapshot();
      }
      try {
        const record = JSON.parse(text);
        if (!record || typeof record !== "object" || Array.isArray(record) || Object.keys(record).sort().join(",") !== RECORD_KEYS || typeof record.updatedAt !== "string" || !record.updatedAt) throw new Error("MIRA_APP_SHELL_STATE_MALFORMED");
        const geometry = decodeGeometry({ x: record.x, y: record.y, width: record.width, height: record.height });
        if (!geometry) throw new Error("MIRA_APP_SHELL_STATE_MALFORMED");
        state = Object.freeze({ ...geometry, updatedAt: record.updatedAt });
      } catch (error) {
        uncertain = true;
        reportFailure(error);
      }
      return snapshot();
    },
    snapshot,
    // A no-op for the same durable geometry: no write, no timestamp
    // rewrite, no error. F02: the same-geometry check runs inside the
    // serialized write tail against the latest durable state, so a call
    // queued behind a pending different-geometry write can never
    // acknowledge early; it then writes its own geometry instead.
    saveGeometry(value) {
      if (retiring || uncertain) return Promise.reject(unavailable());
      const geometry = decodeGeometry(value);
      if (!geometry) return Promise.reject(invalidGeometry());
      return enqueue(() => {
        if (state && sameGeometry(state, geometry)) return snapshot();
        return performWrite(geometry);
      });
    },
    // The only exit capability: returns the acknowledgement/after-response
    // object whose stopOnce schedules the root requestStop exactly once,
    // only after the HTTP response finish/close has occurred.  Failures are
    // reported through reportFailure, never swallowed or retried.
    requestExit() {
      if (!exit) {
        let stopped = false;
        const stopOnce = () => {
          if (stopped) return;
          stopped = true;
          Promise.resolve()
            .then(() => requestStop())
            .catch((error) => reportFailure(error));
        };
        exit = Object.freeze({ stopOnce });
      }
      return exit;
    },
    // Fence new writes and join the actual write tail.
    quiesce() {
      retiring = true;
      return tail;
    },
  });
}
