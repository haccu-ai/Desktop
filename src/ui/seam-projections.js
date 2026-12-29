import {javascript} from './seam-vendor.generated.js';

// source has already passed JSON.parse. Parentheses make it an expression.
function keyRange(source,path){
  const text="("+source+")";
  let node=javascript().language.parser.parse(text).topNode
    .firstChild?.firstChild?.getChild("ObjectExpression");
  let key;
  for(const wanted of path){
    if(node?.name!=="ObjectExpression")return null;
    let value=null;
    for(let p=node.firstChild;p;p=p.nextSibling){
      if(p.name!=="Property")continue;
      const k=p.firstChild;
      if(k?.name==="String"&&JSON.parse(text.slice(k.from,k.to))===wanted){
        key=k;value=p.lastChild; // last duplicate wins
      }
    }
    if(!value)return null;
    node=value;
  }
  // Remove the wrapper offset and select inside the quotes.
  return {from:key.from,to:key.to-2};
}

// Only resolve the root manifest when the user requests Dependencies. Never
// execute it, traverse dependency folders, or open a URL supplied by a file.
const normalized=text=>text.replace(/^\uFEFF/,"").replace(/\r\n?/g,"\n");
export function browserProjections(editor,host,review){
  async function dependencies(){
    const path="package.json",text=await editor.inspect(path);
    if(!text)return [];
    const source=normalized(text),entries=[];
    let manifest;
    try{manifest=JSON.parse(source)}catch{return []}
    for(const section of ["dependencies","devDependencies","optionalDependencies","peerDependencies"]){
      const table=manifest?.[section];
      if(!table||typeof table!=="object"||Array.isArray(table))continue;
      for(const [name,version] of Object.entries(table)){
        if(typeof version!=="string")continue;
        entries.push({label:name+" "+version,go:async()=>{
          if(!await host.open(path)||host.buffer()!==source)return;
          const range=keyRange(source,[section,name]);
          if(range)host.jump(range.from,range.to);
        }});
      }
    }
    return entries;
  }
  async function changes(){
    const history=await editor.history();
    if(!history)return [];
    const rows=new Map();
    for(const {path,before,after} of editor.edits()){
      rows.set(path,{label:path,go:async()=>{
        if(!await host.open(path))return;
        const a=normalized(before),b=normalized(after);
        if(host.buffer()!==b)return;
        let i=0;
        while(i<b.length&&a[i]===b[i])i++;
        host.jump(i,i);
      }});
    }
    for(const row of history){
      for(const path of row.paths)if(!rows.has(path))rows.set(path,{label:path,go:()=>host.open(path)});
    }
    const items=[...rows.values()];
    if(history.length&&review)items.unshift({label:"Workspace history",go:review});
    return items;
  }
  return {dependencies,changes};
}
