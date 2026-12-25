// Relay the unmodified llama.cpp router child protocol. Bind the exact private
// loopback port assigned by the guest router; native inference uses a private
// Unix socket, never an additional TCP listener on the Mac.
import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { createServer } from "node:net";
import { hostStream } from "./bridge.mjs";

async function worker(args) {
  const get = flag => args[args.indexOf(flag)+1];
  const port = Number(get("--port"));
  if (get("--host") !== "127.0.0.1" || !Number.isInteger(port) || port < 1024 || port > 65535)
    throw Error("MIRA_WORKER_BIND");
  for (const name of ["--model","--mmproj"]) {
    const index = args.indexOf(name);
    if (index >= 0) args[index+1] = await realpath(args[index+1]);
  }
  const id = randomUUID();
  const server = createServer({pauseOnConnect:true}, client => {
    client.on("error", () => client.destroy());
    hostStream(["stream",id]).then(peer => {
      peer.on("error", () => client.destroy());
      client.once("close", () => peer.destroy());
      peer.once("close", () => client.destroy());
      // Await the host's one-byte connection acknowledgement before sending HTTP.
      peer.once("data", bytes => {
        if (bytes[0] !== 1) return client.destroy();
        if (bytes.length > 1) client.write(bytes.subarray(1));
        client.pipe(peer).pipe(client);
      });
    }).catch(() => client.destroy());
  });
  server.maxConnections = 12;
  await new Promise((ok,fail) => server.once("error",fail).listen(port,"127.0.0.1",ok));
  const control = await hostStream(["worker",id,...args]);
  control.on("error", () => process.exit(1));
  control.once("end", () => { server.close(); process.stdin.destroy(); });
  process.stdin.pipe(control).pipe(process.stdout);
}
worker(process.argv.slice(2)).catch(() => process.exit(1));
