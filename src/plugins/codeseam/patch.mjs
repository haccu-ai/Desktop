// Pi owns matching, duplicate detection, newline conventions and diff
// generation. Its write is a proposal only; publication is a Shield effect.
import {createEditToolDefinition} from "@earendil-works/pi-coding-agent";
import {join} from "node:path";

export async function proposeEdit(original, edits, signal) {
  signal?.throwIfAborted();
  if (!Buffer.isBuffer(original) || original.includes(0) || original.length>10*1024*1024 ||
      !Array.isArray(edits) || !edits.length || edits.length>128) throw Error("MIRA_CODESEAM_EDIT_INVALID");
  new TextDecoder("utf8",{fatal:true}).decode(original);
  let bytes=0;
  for(const row of edits) {
    if (typeof row?.oldText!=="string" || !row.oldText || typeof row.newText!=="string" ||
        row.newText.includes("\0") || !row.newText.isWellFormed()) throw Error("MIRA_CODESEAM_EDIT_INVALID");
    bytes+=Buffer.byteLength(row.oldText)+Buffer.byteLength(row.newText);
    if(bytes>10*1024*1024) throw Error("MIRA_CODESEAM_EDIT_LIMIT");
  }
  const cwd="/virtual", path="input";
  let proposed;
  function check(target) {
    signal?.throwIfAborted();
    if(target!==join(cwd,path)) throw Error("MIRA_CODESEAM_EDIT_INVALID");
  }
  const tool=createEditToolDefinition(cwd,{operations:{
    access:async target=>check(target),
    readFile:async target=>{check(target);return Buffer.from(original)},
    writeFile:async(target,value)=>{
      check(target);
      if(proposed!==undefined || typeof value!=="string" || Buffer.byteLength(value)>10*1024*1024)
        throw Error("MIRA_CODESEAM_EDIT_LIMIT");
      proposed=value;
    }
  }});
  const result=await tool.execute("edit",{path,edits},signal,undefined,{cwd});
  signal?.throwIfAborted();
  if (proposed===undefined) throw Error("MIRA_CODESEAM_EDIT_INVALID");
  return Object.freeze({content:proposed,diff:result.details.diff,line:result.details.firstChangedLine});
}
