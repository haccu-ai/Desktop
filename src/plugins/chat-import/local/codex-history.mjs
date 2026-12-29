// Codex can keep the conversation itself in SQLite with no rollout file.
// Probe only known metadata columns. Never execute a discovered CLI or tools.
import {constants} from "node:fs";
import {lstat,realpath,open} from "node:fs/promises";
import {join} from "node:path";
import {Readable} from "node:stream";
import {database} from "./discover.mjs";
import {validSourceId} from "../model.mjs";

async function withHistory(root,run) {
  const file=join(root,"thread_history_1.sqlite");
  if(await realpath(file)!==file)throw Error("history path");
  for(const suffix of ["","-wal","-shm","-journal"]){
    const stat=await lstat(file+suffix).catch(error=>{
      if(!suffix || error.code!=="ENOENT")throw error;
    });
    if(stat && (!stat.isFile()||stat.nlink!==1))throw Error("history link");
  }
  const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=await handle.stat({bigint:true});
    const fd="/proc/self/fd/"+handle.fd;
    if(!stat.isFile() || stat.nlink!==1n || await realpath(fd)!==file)throw Error("history file");
    const db=database(fd);
    try{
      db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN");
      if(db.prepare("SELECT type FROM sqlite_schema WHERE name='thread_items'").get()?.type!=="table")throw Error("history schema");
      const actual=await lstat(file,{bigint:true});
      if(actual.dev!==stat.dev || actual.ino!==stat.ino || db.prepare("PRAGMA database_list").get().file!==file)
        throw Error("history replaced");
      return await run(db,stat.dev+":"+stat.ino);
    }finally{db.close();}
  }finally{await handle.close();}
}

export async function availableHistory(root,rows,signal) {
  return withHistory(root,async(db,identity)=>{
    const latest=db.prepare("SELECT rollout_ordinal AS n FROM thread_items WHERE thread_id=? AND item_type IN ('userMessage','agentMessage') ORDER BY rollout_ordinal DESC LIMIT 1");
    const found=[];
    for(const row of rows){
      signal.throwIfAborted();
      const last=latest.get(row.sourceId);
      if(last)found.push({...row,identity,last:last.n});
    }
    return found;
  });
}

// Feed the same transcript adapter used for manual files. The listing's
// high-water mark excludes anything appended while the picker was open.
export async function stageHistory(root,rows,job,signal,staged) {
  return withHistory(root,async(db,identity)=>{
    if(rows.some(row=>row.identity!==identity))throw Error("history replaced");
    const messages=db.prepare("SELECT item_type,item_json,rollout_ordinal FROM thread_items WHERE thread_id=? AND item_type IN ('userMessage','agentMessage') AND rollout_ordinal<=? ORDER BY rollout_ordinal");
    function* lines({sourceId,last,modified}){
      if(!validSourceId(sourceId))throw Error("history id");
      yield JSON.stringify({type:"session_meta",payload:{id:sourceId}})+"\n";
      let end;
      for(const row of messages.iterate(sourceId,last)){
        signal.throwIfAborted();
        const item=JSON.parse(row.item_json);
        if(item.type!==row.item_type)throw Error("history item");
        const user=item.type==="userMessage";
        const text=user?item.content.filter(p=>p?.type==="text"&&typeof p.text==="string").map(p=>p.text).join("\n"):item.text;
        if(typeof text!=="string")throw Error("history text");
        yield JSON.stringify({type:"response_item",timestamp:row.rollout_ordinal===last?modified:undefined,payload:{type:"message",role:user?"user":"assistant",content:text}})+"\n";
        end=row.rollout_ordinal;
      }
      if(end!==last)throw Error("history changed");
    }
    for(const row of rows)staged.push(await job.addFile(row.id+".jsonl",Readable.from(lines(row)),{signal}));
  });
}
