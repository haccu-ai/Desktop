import {validSourceId} from "../model.mjs";
import {availableHistory,stageHistory} from "./codex-history.mjs";
import {randomUUID} from "node:crypto";
import {constants} from "node:fs";
import {open,opendir,realpath,readdir,writeFile,rm} from "node:fs/promises";
import {homedir} from "node:os";
import {basename,dirname,join,resolve} from "node:path";
import {checked as checkDatabase} from "./discover.mjs";
import {codingHeader} from "../adapters/coding.mjs";

const limit = 10000;
const stamp = s => [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(":");

// Only walk vendor history, never an entire user profile or configuration tree.
async function* candidates(root, app, signal, depth = 0) {
  if (await realpath(root) !== root) return;
  for await (const entry of await opendir(root)) {
    signal.throwIfAborted();
    const {name} = entry;
    if (name.startsWith(".")) continue;
    if (entry.isFile() && name.endsWith(".jsonl") && !name.startsWith("agent-")) yield join(root,name);
    if (entry.isDirectory() && (app === "codex" ? depth < 3 && /^\d{2,4}$/.test(name) : depth === 0)) {
      try { yield* candidates(join(root,name),app,signal,depth+1); }
      catch { signal.throwIfAborted(); }
    }
  }
}

async function checked(path, expected, fn) {
  const file = await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat = await file.stat({bigint:true});
    if (!stat.isFile() || stat.nlink !== 1n || await realpath("/proc/self/fd/"+file.fd) !== path ||
        (expected && stamp(stat) !== expected)) throw new Error("changed");
    const value = await fn(file,stat);
    if (stamp(await file.stat({bigint:true})) !== stamp(stat)) throw new Error("changed");
    return value;
  } finally { await file.close(); }
}

function roots(ctx,app) {
  const home = ctx.windowsHome || ctx.home || homedir();
  const env = ctx.windowsHome || ctx.home ? {} : process.env;
  const codex = env.CODEX_HOME || join(home,".codex");
  return app === "codex" ? {codex:resolve(codex,"sessions"),archive:resolve(codex,"archived_sessions")}
    : {claude:resolve(env.CLAUDE_CONFIG_DIR || join(home,".claude"),"projects")};
}

// Read only the vendor title indexes, never credentials or tool history.
// SQLite opens a private snapshot, not the live Codex database (also on WSL).
async function codexTitles(root,job,ids,signal,windows) {
  const history=[];
  const titles=new Map();
  const clean=title=>Array.from(title.trim().split(/[\r\n]/,1)[0]).slice(0,100).join("");
  const save=(id,title)=>{
    if(ids.has(id) && typeof title==="string" && title.trim() && !/^\s*#?\s*AGENTS\.md instructions/i.test(title))
      titles.set(id,clean(title));
  };
  const read=(name,limit)=>checked(join(root,name),null,async(file,stat)=>{
    if(stat.size>limit) throw Error("index too large");
    return file.readFile({signal});
  });
  try {
    const index=await read("session_index.jsonl",16*1024*1024);
    for(const line of index.toString().split("\n")) {
      try { const row=JSON.parse(line);save(row.id,row.thread_name); } catch { /* incomplete last entry */ }
    }
  } catch { signal.throwIfAborted(); }

  const path=job.stagePath();
  try {
    if(await realpath(root)!==root) return {titles,history};
    const names=await readdir(root);
    const name=names.filter(n=>/^state_\d+\.sqlite$/.test(n)).sort((a,b)=>b.localeCompare(a,"en",{numeric:true}))[0];
    if(!name) return {titles,history};
    for(const suffix of ["","-wal"]) {
      if(suffix && !names.includes(name+suffix)) continue;
      await writeFile(path+suffix,await read(name+suffix,64*1024*1024),{flag:"wx",mode:0o600});
    }
    checkDatabase(path,db=>{
      const fields=new Set(db.prepare("PRAGMA table_info(threads)").all().map(r=>r.name));
      const names= ["name","title","preview","first_user_message"].filter(k=>fields.has(k));
      const columns=[...names,...["updated_at","cwd","source","agent_nickname"].filter(k=>fields.has(k))];
      for(const row of db.prepare("SELECT id,"+columns.join(",")+" FROM threads LIMIT 10000").iterate()){
        if(!validSourceId(row.id)||row.agent_nickname||String(row.source).includes("subagent"))continue;
        const title=names.map(k=>row[k]).find(t=>typeof t==="string"&&t.trim()&&!/^\s*#?\s*AGENTS\.md instructions/i.test(t));
        if(title)titles.set(row.id,clean(title));
        if(!windows&&!ids.has(row.id)&&titles.has(row.id)&&["vscode","cli","appServer"].includes(row.source)){
          const date=new Date(row.updated_at*1000);
          if(Number.isFinite(+date))history.push({sourceId:row.id,title:titles.get(row.id),modified:date.toISOString(),
            project:typeof row.cwd==="string"?row.cwd.split(/[\\/]/).at(-1).slice(0,100):""});
        }
      }
    });
  } catch { signal.throwIfAborted(); /* Older schemas still have transcript titles. */ }
  finally { for(const suffix of ["","-wal","-shm"]) await rm(path+suffix,{force:true}); }
  if(history.length){
    try{return {titles,history:await availableHistory(root,history,signal)}}
    catch{signal.throwIfAborted()}
  }
  return {titles,history:[]};
}

export async function codingSelection({app,inspect,ids,job,mine,signal,context,invalid}) {
  if (!["codex","claudecode"].includes(app)) invalid();
  const options = mine.sessions?.options;
  if (inspect ? ids !== undefined : !Array.isArray(ids) || !ids.length || ids.length > limit ||
      app !== mine.sessions?.app || new Set(ids).size !== ids.length || ids.some(id=>!options.has(id))) invalid();
  const list = new Map(), threads = [], staged = [];
  try {
    for (const [key,root] of Object.entries(roots(context,app))) {
      const selected = inspect ? [] : ids.map(id=>options.get(id)).filter(item=>item.key === key);
      if (!inspect && !selected.length) continue;
      try {
        if (inspect) {
          for await (const path of candidates(root,app,signal)) {
            if (list.size >= limit) break;
            try {
              const item = await checked(path,null,async(file,stat)=>{
                const buf = Buffer.alloc(Math.min(262144,Number(stat.size)));
                const {bytesRead} = await file.read(buf);
                const meta = codingHeader(app,buf.toString("utf8",0,bytesRead));
                if (meta) return {sourceId:meta.sourceId,title:meta.title || basename(path,".jsonl"),project:meta.project,
                  modified:new Date(Number(stat.mtimeMs)).toISOString(),stamp:stamp(stat)};
              });
              if (!item) continue;
              const id = randomUUID();
              list.set(id,{key,sourceId:item.sourceId,suffix:path.slice(root.length+1),stamp:item.stamp});
              threads.push({id,title:item.title,project:item.project,modified:item.modified});
            } catch { signal.throwIfAborted(); }
          }
        } else for (const item of selected) {
          await checked(join(root,item.suffix),item.stamp,async file=>{
            staged.push(await job.addFile(randomUUID()+".jsonl",file.createReadStream({autoClose:false}),{signal}));
          });
        }
      } catch (error) {
        signal.throwIfAborted();
        if (!inspect) throw error;
      }
    }
    signal.throwIfAborted();
    if (inspect) {
      if(app==="codex") {
        const {titles,history}=await codexTitles(dirname(roots(context,app).codex),job,new Set([...list.values()].map(r=>r.sourceId)),signal,context.windowsHome);
        for(const row of threads) {
          const item=list.get(row.id);
          row.title=titles.get(item.sourceId)??row.title;
          item.title=titles.get(item.sourceId);
        }
        for(const entry of history){
          if(list.size>=limit)break;
          const id=randomUUID();
          list.set(id,{...entry,id,key:"history"});
          threads.push({id,title:entry.title,modified:entry.modified,project:entry.project});
        }
      }
      mine.sessions={app,options:list};
      return {threads:threads.sort((a,b)=>b.modified.localeCompare(a.modified))};
    }
    const history=ids.map(id=>options.get(id)).filter(item=>item.key==="history");
    if(history.length)await stageHistory(dirname(roots(context,app).codex),history,job,signal,staged);
    if (staged.length !== ids.length) invalid();
    mine.codingTitles=new Map(ids.map(id=>options.get(id)).filter(item=>item.title).map(item=>[item.sourceId,item.title]));
    mine.sessions=null;
    return {ready:true};
  } catch (error) {
    for (const file of staged) await job.removeInput(file);
    signal.throwIfAborted();
    if (error.code === "MIRA_CHAT_IMPORT_TOO_LARGE") throw error;
    invalid();
  }
}
