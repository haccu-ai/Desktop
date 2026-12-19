// Appendix E and the numbered A20 list. Compare instants, never just titles.
import ui from "../../../../config/ui-text.json" with { type:"json" };

export function parseNames(text) {
  if (typeof text!=="string") return null;
  let lines=text.replace(/^\uFEFF/u,"").split(/\r?\n/u).map(line=>line.trim()).filter(Boolean);
  // The owner's A20 list wraps its numbered PROJECTS section in a
  // provenance header and a closing summary. Do not parse prose as rows.
  if (/^ChatGPT projects\b.*oldest threads$/iu.test(lines[0]) && lines.includes("PROJECTS")) {
    lines=lines.slice(lines.indexOf("PROJECTS")+1);
    const last=lines.findLastIndex(line=>/^(?:\d+[.)]\s*)?(?:Project:|Oldest thread:|Created \(UTC\):|INCOMPLETE:)/u.test(line));
    lines=lines.slice(0,last+1);
  }
  const rows=[];
  for (let i=0;i<lines.length;) {
    const line=lines[i++].replace(/^\d+[.)]\s+/u,"");
    if (/^INCOMPLETE:\s*\S/u.test(line)) { rows.push({incomplete:line}); continue; }
    const name=/^Project:\s*(.+)$/u.exec(line)?.[1];
    const title=/^Oldest thread:\s*(.+)$/u.exec(lines[i++])?.[1];
    const stamp=/^Created \(UTC\):\s*(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)$/u.exec(lines[i++])?.[1];
    const time=Date.parse(stamp);
    if (!name || !title || !Number.isFinite(time) || new Date(time).toISOString()!==stamp) return null;
    rows.push({name,title,time});
  }
  return rows.length ? rows : null;
}

export function projectNames(chats,rows,skipMap,eligible) {
  const groups=new Map(), latest=new Map(), unusedNames=[];
  for (const chat of chats) if (chat.projectRef) {
    const group=groups.get(chat.projectRef) ?? {sourceId:chat.projectRef,oldest:chat,last:chat};
    if (chat.createdAt<group.oldest.createdAt) group.oldest=chat;
    if (chat.createdAt>group.last.createdAt) group.last=chat;
    groups.set(chat.projectRef,group);
  }
  const key=(title,time)=>JSON.stringify([title,time]);
  const index=new Map(), counts=new Map();
  for (const group of groups.values()) {
    const k=key(group.oldest.title,group.oldest.createdAt);
    index.set(k,index.has(k)?null:group);
  }
  // Eligibility controls creation, never the uniqueness of an export key.
  if (eligible) for (const id of groups.keys()) if (!eligible.has(id)) groups.delete(id);
  const list=skipMap?null:rows;
  for (const row of list??[]) {
    const k=key(row.title,row.time);
    counts.set(k,(counts.get(k)??0)+1);
  }
  for (const row of list??[]) {
    const k=key(row.title,row.time), group=index.get(k);
    if (!group || !groups.has(group.sourceId) || counts.get(k)!==1) unusedNames.push(row.incomplete??row.name);
    else group.name=row.name;
  }
  const ordered=[...groups.values()].sort((a,b)=>a.oldest.createdAt-b.oldest.createdAt || a.sourceId.localeCompare(b.sourceId));
  let number=0;
  const projects=ordered.map(({sourceId,name,last})=>{
    if (!name) {
      name=ui.chatImport.select.numbered.replace("<nnn>",String(++number).padStart(3,"0"));
      latest.set(sourceId,last.title);
    }
    return {sourceId,name,documents:[],memory:[]};
  });
  const needsMap=projects.length>0 && !list && !skipMap;
  return {projects,latest,needsMap,losses:needsMap?["projectLinks"]:[],mapSkipped:Boolean(skipMap && rows),
    map:list?{counts:{projects:projects.length-latest.size},unusedNames,numbered:projects.filter(p=>latest.has(p.sourceId))}:null};
}
