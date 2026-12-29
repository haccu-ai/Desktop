// Closed schema for a portable session annotation. Neither a path nor a
// permission, and not automatically linked to a workspace of the same name.
const group=row=>typeof row?.name==="string" && row.name.trim() && row.name.length<=200 &&
  !/[\u0000-\u001f]/u.test(row.name) && typeof row.id==="string" && /^[a-z0-9_-]{1,128}$/iu.test(row.id)
  ? {id:row.id,name:row.name,
    ...(typeof row.summary==="string" && row.summary.trim() && row.summary.length<=1000 && !row.summary.includes("\0")?{summary:row.summary}:{}),
    ...(row.filed===false?{filed:false}:{})}:null;
export function codingLabels(record,selected){
  const annotation=selected??record.miraSeam;
  const workspace=group(annotation?.workspace);
  const source=record.miraImport?.app;
  const app=["codex","claudecode"].includes(source)?source:annotation?.app;
  const coding=app==="codex" || app==="claudecode";
  if(!coding && !(annotation?.version===1 && workspace))return null;
  return {version:1,...(coding?{app}:{}),...(annotation?.version===1 && workspace?
    {workspace,task:group(annotation.task)}:{})};
}
