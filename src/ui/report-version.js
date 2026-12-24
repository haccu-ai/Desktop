import { digest, annotationSignature } from "./annotation-signature.js";
import { readAnnotationStatus, noteIsCurrent } from "./annotation-store.js";

export const changed = "Selection changed. Create the report again.";
export const missing = "A source for your saved report changed or is no longer available here. Review the evidence before creating a new report.";

export function canonicalBrief(brief) {
  return {audience:brief.audience ?? "",aim:brief.aim ?? "",terms:[...(brief.terms ?? [])],
    perspectives:[...(brief.perspectives ?? [])],notes:Boolean(brief.notes),match:brief.match ?? "Any"};
}

// Items keep a saved draft's evidence order; anything not in it follows in transcript order.
export function orderItems(items, saved = []) {
  const rank = new Map(saved.map((ref,i)=>[ref.id ?? ref,i]));
  return items.map((item,i)=>({item,i,r:rank.get(item.id)}))
    .sort((a,b)=>(a.r ?? Infinity)-(b.r ?? Infinity) || a.i-b.i || 0)
    .map(row=>row.item);
}

export function reportMaterialKey(refs,evidenceSignature,brief,lenses) {
  return digest(JSON.stringify([refs,evidenceSignature,canonicalBrief(brief),
    lenses.map(p=>[p.id,p.revision,p.name])]));
}

export async function reportVersion({items, brief, personas, target, signal, reload}) {
  const lenses = brief.perspectives.map(id => personas.find(p=>p.id===id));
  if (lenses.some(p=>!p)) throw new Error(changed);
  const instructions = {audience:brief.audience,aim:brief.aim,terms:brief.terms,perspectives:lenses.map(p=>p.name)};
  const fresh = reload && items.length ? await reload(items,signal) : items;
  const index = new Map(fresh.map(p=>[p.id,p]));
  const refs=[], sources=[], guards=[];
  const directNotes = new Set(items.filter(p=>p.kind==="note").map(p=>p.parentItem?.id));
  for (const item of items) {
    signal.throwIfAborted();
    const p=index.get(item.id);
    if (!p || p.unavailable || p.kind!==item.kind || p.personaId!==item.personaId ||
        (!item.loadText && item.text!==p.text)) throw new Error(missing);
    const text = p.loadText ? await p.loadText(signal) : p.text;
    if (!text?.trim()) throw new Error("Couldn’t read " + p.thread + ".");
    const signature=await digest(text);
    const n=refs.length+1;
    refs.push({id:p.id,kind:p.kind,signature});
    let body="["+n+"] "+p.thread+" — "+p.speaker+"\n\n"+text;
    if (p.kind==="note") {
      const parent=p.parentItem;
      const stamp=await annotationSignature(parent);
      guards.push(()=>noteIsCurrent(parent,text,stamp));
    } else if (brief.notes && !directNotes.has(p.id)) {
      const meta=await readAnnotationStatus(p);
      if (!meta.stale && meta.note) {
        const stamp=await annotationSignature(p);
        guards.push(()=>noteIsCurrent(p,meta.note,stamp));
        body+="\nNote: "+meta.note;
      }
    }
    sources.push(body);
  }
  const evidenceSignature=await digest(JSON.stringify(sources));
  // Saved wording belongs to verified material. Only generation depends on the current model.
  const materialKey=await reportMaterialKey(refs,evidenceSignature,brief,lenses);
  const versionKey=await digest(JSON.stringify([materialKey,target&&[target.identity,target.revision,target.connection,target.name]]));
  function validate() {
    signal.throwIfAborted();
    if (!guards.every(check=>check())) throw new Error(changed);
  }
  validate();
  return {refs,materialKey,versionKey,evidenceSignature,validate,sources,instructions,brief};
}

export function reportOutput(text,items) {
  const citations=items.map((p,i)=>"["+(i+1)+"] "+p.thread+" — "+(p.speaker==="Assistant"?"Agent":p.speaker));
  return [{role:"assistant",content:text},{role:"assistant",content:"References\n"+citations.join("\n")}];
}
