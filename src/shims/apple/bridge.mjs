import { createConnection } from "node:net";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";

// Guest-only; never contact a host selected by a setting or a request.
const path = "/run/haccu/host";
export const appleHost = process.platform === "linux" && process.arch === "arm64" && existsSync("/run/haccu/access");
export async function hostStream(args, signal) {
  if (!appleHost) throw Error("MIRA_HOST_UNAVAILABLE");
  const access = await readFile("/run/haccu/access", "utf8");
  signal?.throwIfAborted();
  const socket = createConnection({path, signal});
  socket.write(JSON.stringify([access, ...args]) + "\n");
  return socket;
}
export async function hostCall(args, { signal, timeout = 60000 } = {}) {
  const socket = await hostStream(args,signal);
  return new Promise((resolve, reject) => {
    let reply = "";
    const finish = () => { socket.destroy(); reject(Error("MIRA_HOST_UNAVAILABLE")); };
    const timer = setTimeout(finish, timeout);
    socket.once("error", reject);
    socket.once("close", () => { clearTimeout(timer); reject(Error("MIRA_HOST_UNAVAILABLE")); });
    socket.setEncoding("utf8");
    socket.on("data", data => {
      reply += data;
      if (reply.length > 524288) return finish();
      if (!reply.endsWith("\n")) return;
      try {
        const result = JSON.parse(reply);
        if (!Number.isInteger(result.status)) return finish();
        resolve(result);
      } catch { finish(); }
      socket.destroy();
    });
  });
}
