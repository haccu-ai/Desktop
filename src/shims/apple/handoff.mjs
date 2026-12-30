import { once } from "node:events";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { hostCall, hostStream } from "./bridge.mjs";
import { startTransfer, takeExport } from "./export.mjs";
import { copyVerified } from "../verified-transfer.mjs";
import { desktopSourceName, uncertainDesktopError } from "../share-targets.mjs";

const unavailable = () => Object.assign(Error("MIRA_SHARE_UNAVAILABLE"), {code:"MIRA_SHARE_UNAVAILABLE"});
export async function appleTargets(signal) {
  const reply = await hostCall(["destinations"],{signal});
  return reply.status === 0 && reply.targets?.includes("email") ? ["email"] : [];
}

// One duplex capability per handoff. Retire on the same channel, and
// wait for its close before advertising the end of the provider operation.
const logins = new WeakMap();
async function openLogin(url,signal,onRetire) {
  if (!signal) throw unavailable();
  const prior = logins.get(signal);
  if (prior) await prior();
  signal.throwIfAborted();
  const pending = hostStream(["login",url]);
  const opened = pending.then(async socket => {
    socket.setTimeout(15000,() => socket.destroy(unavailable()));
    // A close carries hadError, never the host’s ready acknowledgement.
    const closed = new Promise(resolve => socket.once("close",() => resolve(false)));
    socket.on("error",() => socket.destroy());
    const first = await Promise.race([once(socket,"data"),closed]);
    if (first?.[0]?.[0] !== 2 || signal.aborted) {socket.destroy();throw unavailable();}
    // Arm both outcomes before acknowledging. Ready and user dismissal can
    // arrive together or in adjacent chunks before the next promise turn.
    const notice = data => {
      if (data[0] === 0 && !retiring && !signal.aborted) dismissed?.();
    };
    const ready = new Promise(resolve => socket.once("data", data => {
      resolve(data[0] === 1);
      if (data[0] !== 1) return;
      if (data.length > 1) notice(data.subarray(1));
      else socket.once("data",notice);
    }));
    socket.write(Buffer.of(1));
    if (!await Promise.race([ready,closed])) {socket.destroy();throw unavailable();}
    socket.setTimeout(0);
    return {socket,closed};
  });
  let retiring;
  const release = complete => retiring ??= opened.then(async ({socket,closed}) => {
    socket.setTimeout(5000,() => socket.destroy());
    if (!socket.destroyed) socket.write(Buffer.of(complete === true ? 1 : 0));
    await closed;
  },() => {});
  logins.set(signal,release);
  signal.addEventListener("abort",release,{once:true});
  const dismissed = onRetire?.(release);
  await opened;
  signal.throwIfAborted();
  return {handedOff:true};
}

export async function appleURL(url,signal,onRetire) {
  const target = new URL(url);
  if (target.origin === "https://auth.openai.com" &&
      ["/oauth/authorize","/api/accounts/authorize"].includes(target.pathname) && target.searchParams.has("redirect_uri"))
    return openLogin(url,signal,onRetire);
  const reply = await hostCall(["open-url",url],{signal});
  if (reply.status !== 0) throw unavailable();
  return {handedOff:true};
}

export async function appleHandoff(kind,lease,fileName,subject = "",signal) {
  const check = () => {signal?.throwIfAborted();lease.assertCurrent();};
  check();
  const handle = await open(lease.path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size !== lease.bytes || info.size > 528*1024*1024) throw unavailable();
    check();
    const name = kind === "open" ? desktopSourceName(fileName) : fileName || "attachment";
    const selected = await startTransfer(["handoff",kind,name,subject ?? ""],signal);
    try {
      const transfer = takeExport(selected.grant,selected.path);
      const source = {bytes:lease.bytes,sha256:lease.sha256,handle};
      await transfer(source,consume => copyVerified(source,consume,check),check);
      return {handedOff:true};
    } catch (error) {
      if (error.committed) throw uncertainDesktopError(error);
      throw error;
    } finally { selected.close?.(); }
  } finally { await handle.close(); }
}
