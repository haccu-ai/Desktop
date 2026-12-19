export function createBwrapStatusParser() {
  let bytes = 0, partial = Buffer.alloc(0), childPid = null, exitCode = null, ended = false;
  const invalid = () => { throw new Error("HOST_COMMAND_STATUS_INVALID"); };
  function line(value) {
    if (value.length > 4096) invalid();
    let record;
    try { record = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(value)); } catch { invalid(); }
    if (!record || typeof record !== "object" || Array.isArray(record)) invalid();
    if (Object.hasOwn(record, "child-pid")) {
      if (childPid !== null || !Number.isSafeInteger(record["child-pid"]) || record["child-pid"] < 1) invalid();
      childPid = record["child-pid"];
    }
    if (Object.hasOwn(record, "exit-code")) {
      if (exitCode !== null || !Number.isInteger(record["exit-code"]) || record["exit-code"] < 0 || record["exit-code"] > 255) invalid();
      exitCode = record["exit-code"];
    }
  }
  return Object.freeze({
    push(chunk) {
      if (ended || !Buffer.isBuffer(chunk)) invalid();
      bytes += chunk.length;
      if (bytes > 16384) invalid();
      partial = Buffer.concat([partial, chunk]);
      let newline;
      while ((newline = partial.indexOf(10)) !== -1) { line(partial.subarray(0, newline)); partial = partial.subarray(newline + 1); }
      if (partial.length > 4096) invalid();
    },
    end() { if (!ended) { ended = true; if (partial.length) line(partial); partial = Buffer.alloc(0); } },
    snapshot() { return Object.freeze({ childPid, exitCode, bytes }); },
  });
}
export function bwrapLifetimeLayout(includedHostFds) {
  if (!Array.isArray(includedHostFds) || includedHostFds.some(fd => !Number.isSafeInteger(fd) || fd < 0)) throw new Error("HOST_COMMAND_DESCRIPTOR_INVALID");
  const statusFd = includedHostFds.length + 3, lifeFd = statusFd + 1;
  return Object.freeze({ statusFd, lifeFd,
    stdio: Object.freeze(["ignore", "pipe", "pipe", ...includedHostFds, "pipe", "pipe"]),
    options: Object.freeze(["--json-status-fd", String(statusFd), "--sync-fd", String(lifeFd)]),
  });
}
