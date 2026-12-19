// O8 + #393. Read a member once, place it only by evidence from this archive.
// Titles and original filenames are labels, never paths to open or join keys.
import { createHash } from "node:crypto";
import { extname } from "node:path";
import { ATTACHMENT_FORMATS } from "../../../lib/attachment-formats.mjs";
import { LIMITS } from "../records.mjs";
import { validSourceId } from "../model.mjs";
import { JOB_LIMITS } from "../job.mjs";

export async function attachFiles(group,{files,projects,owners,refuse,signal,extractAttachment,totals}) {
  const {threads,library,aliases,refs,members}=group;
  const seen=new Set(), chatOf=new WeakMap();
  for (const [chatId,messages] of threads) for (const message of messages.values())
    chatOf.set(message,chatId);
  async function place(item,entry,aliasOnly=false) {
    signal?.throwIfAborted();
    const id=item.file_id, path=id+".dat", member=members.get(path);
    if (seen.has(id)) { refuse(entry,"reason.damaged",path);return; }
    seen.add(id);
    const name=(typeof item.file_name==="string" && item.file_name) || aliases.get(path);
    if (!validSourceId(id)) return refuse(entry,"reason.damaged",name||path);
    const projectRef=item.is_project && projects.has(item.gizmo_id)?item.gizmo_id:null;
    const thread=threads.get(item.origination_thread_id);
    const origin=thread?.get(item.origination_message_id);
    const targets=new Set(refs.get(id)??[]);
    if(origin) targets.add(origin);
    const user=[...targets].filter(m=>m.role==="user");
    const assistant=[...targets].filter(m=>m.role==="assistant");
    const format=name && ATTACHMENT_FORMATS.get(extname(name).toLowerCase());
    if (aliasOnly && (!format?.startsWith("image/") || !user.length)) return refuse(entry,"reason.unsupported",name||path);
    if (!member) {
      if (name) for(const m of aliasOnly?user:targets) m.attachments.push({kind:"file",name,missing:true,
        ...(Number.isSafeInteger(item.file_size_bytes)?{size:item.file_size_bytes}:{})});
      if (!name || (!user.length && !assistant.length) || projectRef) refuse(entry,"reason.notFound",name||path);
      else owners.push({entry,name,missing:true,recipients:aliasOnly?user:[...user,...assistant]});
      return;
    }
    // The reader already bounded, hashed and CRC-checked every staged member.
    totals[aliasOnly?"additional":"library"]++;
    const loose=!projectRef && !targets.size;
    if (!loose && !projectRef && !user.length && !assistant.length) return refuse(entry,"reason.unsupported",name||path);
    if (loose) totals[thread?"thread":"unfiled"]++;
    if (!format) return refuse(entry,"reason.unsupported",name||path);
    if (!member.size) return refuse(entry,"reason.empty",name);
    const image=format.startsWith("image/");
    if (member.size>(image?LIMITS.imageBytes:JOB_LIMITS.elementBytes)) return refuse(entry,"reason.tooLarge",name);
    const bytes=await member.buffer();
    signal?.throwIfAborted();
    if (projectRef || (loose && (!thread || validSourceId(item.origination_thread_id)))) files.push({sourceId:id,name,bytes,projectRef,
      ...(projectRef && targets.size?{linkedChats:[...new Set([...targets].map(m=>chatOf.get(m)).filter(validSourceId))]}:{}),
      chatRef:loose && thread?item.origination_thread_id:null});
    if (!aliasOnly && assistant.length) {
      // Message markers are per reference; the original bytes belong to
      // one library item, even when several chats share a destination.
      const bodyHash=member.sha256??createHash("sha256").update(bytes).digest("hex");
      const outputHash=createHash("sha256").update(JSON.stringify([id,bodyHash])).digest("hex");
      for (const m of assistant) m.attachments.push({kind:"file",name,outputHash});
      if (!projectRef) for (const chatRef of new Set(assistant.map(m=>chatOf.get(m))))
        if (validSourceId(chatRef)) files.push({sourceId:id,name,bytes,projectRef:null,chatRef});
    }
    // The chat graph is validated later. Keep only references to its recipients,
    // not a second copy of the bytes. Independent project/unfiled files survive.
    const remember=()=>owners.push({entry,name,aliasOnly,
      threadId:loose?item.origination_thread_id:null,recipients:aliasOnly?user:[...user,...assistant]});
    if (!projectRef && (loose?thread:!aliasOnly && assistant.length)) remember();
    if (!user.length) return;
    let attachment;
    if (image) attachment={kind:"image",name,dataUrl:"data:"+format+";base64,"+bytes.toString("base64")};
    else if (format.startsWith("audio/")) attachment={kind:"audio",name,data:bytes.toString("base64"),mimeType:format};
    else {
      try {
        const {text}=await extractAttachment({name,body:bytes},signal);
        if (!text?.trim()) return refuse(entry,"reason.empty",name);
        attachment={kind:"text",name,content:text};
      } catch {signal?.throwIfAborted();return refuse(entry,"reason.cantRead",name);}
    }
    if (!projectRef && (aliasOnly || !assistant.length)) remember();
    for (const m of user) m.attachments.push(attachment);
  }
  for (const {item,entry} of library) await place(item,entry);
  for (const [path] of aliases) {
    if (!path.endsWith(".dat")) continue;
    const id=path.slice(0,-4);
    if (!seen.has(id) && refs.has(id)) await place({file_id:id},group.aliasEntry,true);
  }
  for (const [path,member] of members) {
    const id=path.slice(0,-4);
    if (seen.has(id)) continue;
    refuse(member,"reason.unsupported");
  }
  // A message may name a file with no corresponding library or alias row.
  const missing=new Map();
  for (const {asset,message,entry} of group.named) {
    if (seen.has(asset.id)) continue;
    const key=typeof asset.id==="string" && asset.id?asset.id:asset;
    if (!missing.has(key)) missing.set(key,{entry,name:asset.name,missing:true,recipients:[]});
    if (!message) continue;
    missing.get(key).recipients.push(message);
    message.attachments.push({kind:"file",name:asset.name,missing:true,
      ...(Number.isSafeInteger(asset.size)?{size:asset.size}:{})});
  }
  for(const row of missing.values()) owners.push(row);
}
