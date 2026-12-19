const invalid = () => new Error("MIRA_NATIVE_DIALOG_CLEANUP_UNPROVED");

const exactKeys = (value, keys) =>
  value &&
  typeof value === "object" &&
  Object.keys(value).sort().join(",") === [...keys].sort().join(",");

// The parent protocol is intentionally operation-local: it owns no process, timer,
// durable state, or AppProcess reference.  It validates raw supervisor records only;
// native-files remains the typed operationId boundary.
export function createNativeProtocol(mode) {
  if (mode !== "ui" && mode !== "desktop") throw invalid();
  const childEvent = mode === "ui" ? "ui_child" : "desktop_child";
  const completeEvent = mode === "ui" ? "ui_complete" : "desktop_complete";
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "";
  let child;
  let completion;
  let finished = false;
  const acceptLine = (line) => {
    if (!line || completion) throw invalid();
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      throw invalid();
    }
    if (!child) {
      if (
        !exactKeys(record, ["v", "event", "pid"]) ||
        record.v !== 1 ||
        record.event !== childEvent ||
        !Number.isSafeInteger(record.pid) ||
        record.pid < 1
      )
        throw invalid();
      child = Object.freeze({ pid: record.pid });
      return;
    }
    if (
      !exactKeys(record, ["v", "event", "payloadExitCode", "stopped", "jobEmpty"]) ||
      record.v !== 1 ||
      record.event !== completeEvent ||
      !Number.isInteger(record.payloadExitCode) ||
      typeof record.stopped !== "boolean" ||
      record.jobEmpty !== true
    )
      throw invalid();
    completion = Object.freeze({
      payloadExitCode: record.payloadExitCode,
      stopped: record.stopped,
      jobEmpty: record.jobEmpty,
    });
  };
  return Object.freeze({
    feed(bytes) {
      if (finished) throw invalid();
      let text;
      try {
        text = decoder.decode(bytes, { stream: true });
      } catch {
        throw invalid();
      }
      pending += text;
      if (Buffer.byteLength(pending) > 262144) throw invalid();
      for (;;) {
        const newline = pending.indexOf("\n");
        if (newline < 0) return;
        acceptLine(pending.slice(0, newline));
        pending = pending.slice(newline + 1);
      }
    },
    finish() {
      if (finished) throw invalid();
      finished = true;
      try {
        pending += decoder.decode();
      } catch {
        throw invalid();
      }
      if (pending || !child || !completion) throw invalid();
      return Object.freeze({ child, completion });
    },
  });
}
