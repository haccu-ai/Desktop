// Only the report owner's records travel. Never enumerate arbitrary values into a backup.
import {reportMaterialKey} from "./report-version.js";
import {digest} from "./annotation-signature.js";

const draft = "mira.report.draft.", passage = "mira.report.passage.";
const scopes = new Map([["project","projects"],["thread","chats"],["portfolios","portfolios"],["libraries","libraries"],["personas","personas"]]);
const entities = new Map([["thread","chats"],["project","projects"],["portfolio","portfolios"],["library","libraries"],["persona","personas"]]);
const parse = text => { try { return JSON.parse(text); } catch { return null; } };
const lookup = (maps,kind,id) => maps[kind]?.get(id);
const list = value => Array.isArray(value) ? value : [];
export const reportKey = key => typeof key==="string" && (key.startsWith(passage)||key.startsWith(draft));

export function reportRecords(storage = localStorage) {
  const records = {};
  for (let i=0;i<storage.length;i++) {
    const key=storage.key(i);
    if (reportKey(key)) records[key]=storage.getItem(key);
  }
  return records;
}

// Apply the same selection on both sides. A mixed report must not disclose
// excluded material. IDs inside free text are never rewritten.
function mappedItem(id,maps,allowNote=true) {
  const parts=parse(id);
  if (!Array.isArray(parts)) return;
  const [kind,key,index]=parts;
  if (parts.length===3 && typeof key==="string" && Number.isSafeInteger(index) && index>=0) {
    const chat=lookup(maps,"chats",kind);
    const message=maps.messages?.get(id) ?? key;
    if (chat) return JSON.stringify([chat,message,index]);
  }
  if (parts.length!==2 || typeof key!=="string") return;
  let next;
  if (kind==="note" && allowNote) next=mappedItem(key,maps,false);
  else if (kind==="source") {
    const token=/^mira-source:([a-f0-9-]+):([1-9]\d*)$/.exec(key);
    if (token) next=maps.documents?.get(token[1])===true ? key : maps.paths?.get(key);
  } else if (entities.has(kind)) next=lookup(maps,entities.get(kind),key);
  if (next) return JSON.stringify([kind,next]);
}

const strings = values => values.every(value=>value===undefined || typeof value==="string");
const tagList = value => value===undefined || (Array.isArray(value) && strings(value));

async function mappedDraft(row,maps) {
  if (typeof row?.text!=="string" || row.refs!=null && !Array.isArray(row.refs)) return;
  if (!strings([row.name,row.id,row.pending,row.materialKey,row.versionKey,row.evidenceSignature])) return;
  if (row.blocks!=null && (!Array.isArray(row.blocks) || row.blocks.some(block=>
      !Number.isSafeInteger(block?.start) || block.start<0 || !strings([block.role,block.speaker])))) return;
  if (row.manual && (!row.blocks?.length || !row.refs?.length)) return;
  const refs=[];
  for (const ref of list(row.refs)) {
    const id=mappedItem(ref?.id,maps);
    if (!id || !strings([ref.kind,ref.signature])) return;
    refs.push({...ref,id});
  }
  const brief=row.brief;
  if (brief!=null && (typeof brief!=="object" || Array.isArray(brief) ||
      !strings([brief.aim,brief.audience,brief.match]) || !tagList(brief.terms) || !tagList(brief.perspectives))) return;
  const perspectives=list(brief?.perspectives).map(id=>maps.personas?.get(id));
  if (perspectives.some(id=>!id)) return;
  // Remap verified IDs, not changed evidence. Persona revisions cannot be
  // inferred from IDs; keep their original guard and archived wording.
  let materialKey=row.materialKey;
  if (materialKey && brief && !perspectives.length && Array.isArray(row.refs) &&
      materialKey===await reportMaterialKey(row.refs,row.evidenceSignature,brief,[]))
    materialKey=await reportMaterialKey(refs,row.evidenceSignature,brief,[]);
  return {...row,materialKey,...(row.refs && {refs}),...(brief && {brief:{...brief,perspectives}})};
}

export async function mapReports(records, ids) {
  const maps=Object.fromEntries(Object.entries(ids).map(([kind,pairs])=>[kind,new Map(pairs)]));
  const out={};
  for (const [key,value] of Object.entries(records)) {
    if (!reportKey(key) || typeof value!=="string") continue;
    const record=parse(value);
    if (!record || typeof record!=="object" || Array.isArray(record)) continue;
    if (key.startsWith(passage)) {
      if (!strings([record.note,record.signature]) ||
          ![record.tags,record.noteTags].every(t=>typeof t==="string" || tagList(t))) continue;
      const old=key.slice(passage.length), id=mappedItem(old,maps);
      if (!id) continue;
      if (old!==id && parse(old).length===2 && record.signature===await digest(old)) record.signature=await digest(id);
      out[passage+id]=JSON.stringify(record);
    } else {
      const scope=key.slice(draft.length), dot=scope.indexOf("."), kind=scope.slice(0,dot);
      if (!scopes.has(kind)) continue;
      const owner=lookup(maps,scopes.get(kind),scope.slice(dot+1));
      if (!owner) continue;
      const rows=[];
      for (const row of Array.isArray(record.drafts)?record.drafts:[record]) {
        const next=await mappedDraft(row,maps);
        if (next) rows.push(next);
      }
      if (rows.length) out[draft+kind+"."+owner]=JSON.stringify(record.drafts ? {drafts:rows} : rows[0]);
    }
  }
  return out;
}

export function selectedReports(chosen,documentIds=[]) {
  const ids={documents:documentIds.map(id=>[id,true])};
  for (const {kind,id} of chosen) {
    if (kind==="documents" || kind==="indices") continue;
    const bucket=kind==="sources"?"libraries":kind;
    (ids[bucket]??=[]).push([id,id]);
  }
  return mapReports(reportRecords(),ids);
}

// The restore receipt owns only the keys it actually changes. Never put
// unrelated reports into the host ledger or overwrite an existing annotation.
export function currentReports(keys) {
  const values={};
  for (const key of keys.filter(reportKey)) {
    const raw=localStorage.getItem(key);
    if (raw!==null) values[key]=raw;
  }
  return values;
}
export async function restoreReports(reports,resume) {
  if (!reports) return {};
  const incoming=await mapReports(reports.records,reports.ids);
  const present=resume ? resume.before?.reports ?? {} : currentReports(Object.keys(incoming));
  for (const key of Object.keys(incoming)) {
    if (!Object.hasOwn(present,key)) continue;
    const local=parse(present[key]), restored=parse(incoming[key]);
    delete incoming[key];
    if (!key.startsWith(draft) || !local) continue;
    const rows=Array.isArray(local.drafts)?local.drafts:[{id:"legacy",...local}];
    if (!rows.every(row=>typeof row?.text==="string")) continue;
    const taken=new Set(rows.map(row=>row.id??"legacy"));
    const add=(restored.drafts??[restored]).filter(row=>!taken.has(row.id??"legacy"));
    if (add.length) incoming[key]=JSON.stringify({drafts:[...rows,...add]});
  }
  return incoming;
}
