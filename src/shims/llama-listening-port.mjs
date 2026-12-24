// Accept the two exact vendor spellings, but never resolve the printed host.
// Both consumers connect exclusively to the configured numeric loopback.
export const listeningAnnouncement = /(?:^|\n)(?:\d+\.\d{2}\.\d{3}\.\d{3} I )?srv  server_on_li: listening on http:\/\/(?:127\.0\.0\.1|localhost):([0-9]+)\r?\n/;

// S-APP child-stream bridge: llama owns socket allocation and keeps the bound socket.
// Pinned llama-server public startup announcement: server_on_listening
// emits "listening on %s" through the twelve-character SRV_INF prefix, i.e.
// "srv  server_on_li: listening on http://127.0.0.1:<port>" with the vendor's
// normal "M.ss.ms.us I " logging prefix. This module neither allocates nor probes ports.
export function observeLlamaListeningPort(child, signal, { timeoutMs = 15000 } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw new Error("MIRA_LLAMA_ENDPOINT_UNAVAILABLE");
  let buffer = "", discard = false, terminal = false, resolvePort, rejectPort;
  const promise = new Promise((resolve, reject) => { resolvePort = resolve; rejectPort = reject; });
  // The caller must first validate its separate supervisor handshake; retain a rejection
  // for that caller without an unhandled rejection while the handshake is pending.
  promise.catch(() => {});
  const finish = (error, port) => {
    if (terminal) return;
    terminal = true; clearTimeout(timer);
    child.stderr.off("data", data); child.stderr.off("end", ended);
    child.off("error", failed); child.off("close", ended); signal?.removeEventListener("abort", aborted);
    if (error) rejectPort(error); else resolvePort(port);
  };
  let loaderFailure;
  const unavailable = () => new Error("MIRA_LLAMA_ENDPOINT_UNAVAILABLE", { cause: loaderFailure });
  const failed = (error) => finish(error);
  const ended = () => finish(unavailable());
  const aborted = () => finish(signal.reason || unavailable());
  const data = (chunk) => {
    for (const part of chunk.toString("utf8").split(/(?<=\n)/)) {
      const complete = part.endsWith("\n");
      if (!discard) buffer += part;
      if (buffer.length > 8192) { buffer = ""; discard = true; }
      if (!complete) continue;
      if (!discard) {
        // Only classify the dynamic loader's own fixed diagnostic, never
        // relay its path or arbitrary model/server output.
        if (/(?:^|\/)llama-server: error while loading shared libraries: libcuda\.so\.1: cannot open shared object file: No such file or directory\r?\n$/.test(buffer))
          loaderFailure = new Error("LLAMA_NVIDIA_DRIVER_LIBRARY_MISSING");
        const match = listeningAnnouncement.exec(buffer);
        if (match) {
          const port = Number(match[1]);
          if (match[1].startsWith("0") || !Number.isInteger(port) || port < 1 || port > 65535) return finish(unavailable());
          return finish(undefined, port);
        }
      }
      buffer = ""; discard = false;
    }
  };
  const timer = setTimeout(ended, timeoutMs);
  child.stderr.on("data", data); child.stderr.once("end", ended);
  child.once("error", failed); child.once("close", ended); signal?.addEventListener("abort", aborted, { once: true });
  if (signal?.aborted) aborted();
  return { promise, cancel: ended };
}
