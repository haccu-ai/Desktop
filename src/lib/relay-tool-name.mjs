import {createHash} from "node:crypto";

export function relayToolName(id,name,description,inputSchema){
  // Stock remembers permission by server + tool name. Keep a stable
  // identity across restart, never across a changed tool contract.
  const digest=createHash("sha256").update(JSON.stringify([name,description??name,inputSchema]))
    .digest("base64url").slice(0,16);
  const prefix="mcp__"+id+"__";
  const room=64-prefix.length-17;
  const label=name.length<=room?name:name.slice(0,room-11)+"_"+
    createHash("sha256").update(name).digest("base64url").slice(0,10);
  return prefix+label+"_"+digest;
}
