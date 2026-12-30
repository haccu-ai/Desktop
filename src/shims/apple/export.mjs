// A single authenticated connection spans the host panel and the final
// commit. The guest never receives a host path or a reusable write grant.
import { randomUUID } from "node:crypto";
import { hostStream } from "./bridge.mjs";

const pending = new WeakMap();
const denied = () => Object.assign(Error("MIRA_EXPORT_DENIED"), {code:"MIRA_EXPORT_DENIED"});

export const chooseExport = (fileName,signal,protectedFolder) =>
  startTransfer(protectedFolder ? ["save",fileName,"protected"] : ["save",fileName],signal);
export async function startTransfer(request,signal) {
  const socket = await hostStream(request,signal);
  const close = () => socket.destroy();
  socket.on("error",close);
  socket.setTimeout(600000,close);
  const reader = socket[Symbol.asyncIterator]();
  const status = async () => {
    const {done,value} = await reader.next();
    if (done || value.length !== 1) throw denied();
    return value[0];
  };
  const write = bytes => new Promise((resolve,reject) => {
    socket.write(bytes,error => error ? reject(error) : resolve());
  });
  try {
    const response = await status();
    if (!response) { close(); return {cancelled:true}; }
    // Only before the host grants a transfer. Never retry a commit.
    if (response === 5 && request[0] === "save") throw Object.assign(Error("MIRA_EXPORT_PROTECTED_DESTINATION"),
      {code:"MIRA_EXPORT_PROTECTED_DESTINATION"});
    if (response !== 1) throw denied();
    const grant = Object.freeze({path:"/host-export/"+randomUUID()});
    pending.set(grant,async (source,copy,check) => {
      socket.setTimeout(60000);
      const header = Buffer.alloc(40);
      header.writeBigUInt64BE(BigInt(source.bytes));
      Buffer.from(source.sha256,"hex").copy(header,8);
      await write(header);
      await copy(write);
      check();
      // An explicit byte after the verified stream is the only commit.
      // A cancelled or truncated transfer cannot replace the destination.
      let result;
      try {
        await write(Buffer.from([1]));
        result = await status();
      } catch { result = 3; }
      if (result === 3) throw Object.assign(Error("MIRA_EXPORT_COMMIT_UNCERTAIN"),
        {code:"MIRA_EXPORT_COMMIT_UNCERTAIN",committed:true});
      if (result !== 2) throw denied();
    });
    return {path:grant.path,grant,close:() => {pending.delete(grant); close();}};
  } catch (error) { close(); throw error; }
}

export function takeExport(grant,destination) {
  const transfer = pending.get(grant);
  if (!transfer || grant.path !== destination) throw denied();
  pending.delete(grant);
  return transfer;
}
