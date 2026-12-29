import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";

const hash=text=>createHash("sha256").update(text).digest("hex");
const binding="code-editor-lock";
const target=new URL("../../config/distribution/legal-notice-inputs.json",import.meta.url);

export async function syncNotices(entries,lockText,check){
  const source=await readFile(target,"utf8");
  const catalogue=JSON.parse(source);
  catalogue.bindings=catalogue.bindings.filter(row=>row.id!==binding);
  catalogue.bindings.push({id:binding,path:"tools/code-editor/package-lock.json",sha256:hash(lockText)});
  const old=new Set(catalogue.components.filter(row=>row.metadata.binding===binding)
    .flatMap(row=>row.notices.map(ref=>ref.sha256)));
  catalogue.components=catalogue.components.filter(row=>row.metadata.binding!==binding);
  for(const [pkg,{metadata,license}] of entries){
    const {name,version}=JSON.parse(metadata);
    const sha256=hash(license);
    catalogue.texts[sha256]=license;
    catalogue.components.push({
      id:"code-editor:"+name,family:"code-editor",name,version,scope:"bundled",
      location:"src/ui/seam-vendor.generated.js",license:"MIT",
      metadata:{binding,path:pkg+"/package.json",sha256:hash(metadata)},
      evidence:"bundled_notice",notices:[{binding,path:pkg+"/LICENSE",sha256}]
    });
  }
  for(const row of catalogue.components)for(const ref of row.notices)old.delete(ref.sha256);
  for(const key of old)delete catalogue.texts[key];
  const output=JSON.stringify(catalogue,null,2)+"\n";
  if(check)assert(output===source,"Editor notice catalogue is stale");
  else if(output!==source)await writeFile(target,output);
}
