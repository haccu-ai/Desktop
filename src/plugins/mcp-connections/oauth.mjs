// This plugin owns storage placement and explicit user intent only. Pi 1.11's
// public pi-mcp entry points own discovery, callback validation, PKCE and refresh.
// No extra agent session, auth.json, global mcp.json or private Pi imports.
import {completeMcpSignIn,listenForLoopbackSignIn,startMcpSignIn,waitForLoopbackSignIn} from "@earendil-works/pi-mcp/oauth";
import {createHash} from "node:crypto";
import {join} from "node:path";
import {lstat,mkdir,unlink} from "node:fs/promises";
import {readCheckedFile} from "../../lib/checked-read.mjs";
import {atomicReplaceFile} from "../../lib/atomic-file.mjs";

const limit=1024*1024;
const fail=()=>{throw Error("MIRA_MCP_STATE")};

export async function privateFolder(folder){
  await mkdir(folder,{recursive:true,mode:0o700});
  const info=await lstat(folder);
  if(!info.isDirectory() || info.uid!==process.getuid() || info.mode&0o077) fail();
  return info;
}

// The application owns a single writer per data root. Sign-out retires the
// current connection, including any in-flight refresh, before deleting state.
export function credentialStore(dataRoot,id,url,clientId) {
  const folder=join(dataRoot,"mcp-connections");
  const key=createHash("sha256").update(JSON.stringify([id,url,clientId])).digest("hex");
  const file=join(folder,key+".json");
  let tail=Promise.resolve();
  async function check() {
    const info=await privateFolder(folder);
    const row=await lstat(file).catch(error=>{if(error.code!=="ENOENT")throw error});
    if(row && (!row.isFile() || row.uid!==info.uid || row.mode&0o077 || row.nlink!==1 || row.size>limit))fail();
    return row;
  }
  return Object.freeze({
    async load(){
      const row=await check();
      if(row)return JSON.parse(await readCheckedFile(file,row,"utf8"));
    },
    async save(state){
      const bytes=JSON.stringify(state);
      if(Buffer.byteLength(bytes)>limit)fail();
      await check();
      await atomicReplaceFile(file,bytes);
    },
    withRefreshLock(action){
      const result=tail.then(action);
      tail=result.catch(()=>{});
      return result;
    },
    async clear(){await tail;if(await check())await unlink(file)}
  });
}

export function secureAddress(value) {
  const url=new URL(value);
  if(url.username || url.password || !(url.protocol==="https:" ||
    (url.protocol==="http:" && ["localhost","127.0.0.1","[::1]"].includes(url.hostname))))
    throw Error("MIRA_MCP_ADDRESS");
  return url;
}

export async function signIn({serverUrl,store,settings,challenge,clientName},openUrl,signal){
  signal.throwIfAborted();
  const {callback,redirectUrl}=await listenForLoopbackSignIn({serverUrl,store,settings});
  try{
    const options={serverUrl,store,settings,challenge,clientName,redirectUrl,signal};
    const authorization=await startMcpSignIn(options);
    if(authorization.kind==="authorized")return;
    signal.throwIfAborted();
    // Arm Pi's one-shot state listener before launching the browser: a saved
    // sign-in can redirect before a native opener acknowledges the request.
    const url=secureAddress(authorization.authorizationUrl).href;
    const [response]=await Promise.all([
      waitForLoopbackSignIn({callback,authorization,signal}),
      Promise.resolve().then(()=>openUrl(url,signal))
    ]);
    await completeMcpSignIn({...options,authorization,response});
  }finally{await callback.close()}
}
