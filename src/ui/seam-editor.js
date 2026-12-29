// One controller per Desktop session. A draft never grants access: even a
// buffered file needs a fresh Shield read before it can be shown again.
const fail=kind=>{throw Error("MIRA_CODESEAM_"+kind)};
const digest=async text=>Array.from(new Uint8Array(
  await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text))),
  byte=>byte.toString(16).padStart(2,"0")).join("");

export function createSeamEditor(api,catalog){
  let active,doc,generation=0,pending,writes=0;
  const drafts=new Map();
  const need=()=>active??fail("UNBOUND");
  const dirty=file=>file.text!==file.base;
  const remember=file=>{
    if(dirty(file))drafts.set(file.key,file);
    else drafts.delete(file.key);
  };
  const view=()=>doc?{path:doc.path,text:doc.text,dirty:dirty(doc),changed:doc.changed}:null;
  function disconnect(){
    generation++;
    active?.controller.abort();
    active=doc=null;
  }
  async function connect(conversationId){
    disconnect();
    const token=generation;
    const state=await catalog.refresh();
    if(token!==generation)return null;
    const seam=state.seams.find(row=>row.conversationId===conversationId);
    const workspace=state.workspaces.find(row=>row.id===seam?.workspaceId);
    if(!workspace?.locationId||!workspace.rootId)return false;
    const {id:workspaceId,locationId,rootId}=workspace;
    active={scope:[conversationId,workspaceId,locationId,rootId],controller:new AbortController(),
      fields:{conversationId,workspaceId,revision:state.revision}};
    return true;
  }

  async function post(binding,kind,fields,write=false){
    const reply=await api("/_runtime/codeseam/editor",{method:"POST",
      headers:{"content-type":"application/json","x-ui-action":kind},
      body:JSON.stringify({...binding.fields,kind,...fields}),
      signal:write?undefined:binding.controller.signal});
    if(!Object.hasOwn(reply,"result"))fail("INVALID");
    return reply.result;
  }
  async function query(kind,fields={}){
    const binding=need();
    try{
      const result=await post(binding,kind,fields);
      return active===binding?result:null;
    }catch(error){if(active===binding)throw error;return null}
  }
  // Read-only view of a single approved path. A dependency view may need
  // the user's unsaved manifest, but must not replace the active document.
  async function inspect(path){
    const binding=need();
    const result=await query("read",{path});
    if(!result || result.text===null)return null;
    if(typeof result.text!=="string"||await digest(result.text)!==result.digest)fail("TEXT_ONLY");
    if(active!==binding)return null;
    return drafts.get(JSON.stringify([...binding.scope,path]))?.text??result.text;
  }
  function edits(){
    const scope=need().scope;
    const rows=[];
    for(const draft of drafts.values()){
      if(JSON.stringify([...scope,draft.path])!==draft.key)continue;
      rows.push({path:draft.path,before:draft.base??"",after:draft.text});
    }
    return rows;
  }
  function open(path){
    return readDocument(path);
  }
  async function refresh(){
    // A read in flight must retry even when the new document is not visible yet.
    writes++;
    if(!doc)return null;
    return readDocument(doc.path,true);
  }
  async function readDocument(path,refreshing=false){
    const binding=need(),token=++generation;
    if(!refreshing)doc=null;
    const key=JSON.stringify([...binding.scope,path]);
    try{
      let result,start;
      do{
        while(pending)await pending;
        if(token!==generation)return null;
        start=writes;
        result=await query("read",{path});
        if(token!==generation)return null;
        if(!(result?.text===null && result.digest===null) &&
          (typeof result?.text!=="string"||await digest(result.text)!==result.digest))fail("TEXT_ONLY");
        if(token!==generation)return null;
      }while(start!==writes);
      if(result.digest===null&&!drafts.has(key)){
        if(!refreshing)fail("MISSING");
        doc=null;
        return {deleted:true};
      }
      const held=drafts.get(key);
      doc=held??{key,path,text:result.text};
      // Keep the original expectation for a draft. A new read may have
      // discovered an external save; never turn that into write permission.
      doc.changed=Boolean(held && held.expected!==result.digest);
      doc.base=result.text;
      doc.latest=result.digest;
      if(!doc.changed)doc.expected=result.digest;
      if(!dirty(doc)){doc.expected=result.digest;doc.changed=false}
      remember(doc);
      return view();
    }catch(error){
      if(token!==generation)return null;
      doc=null;
      throw error;
    }
  }
  function edit(text){
    if(!doc||typeof text!=="string")fail("INVALID");
    doc.text=text;
    remember(doc);
  }
  function revert(){
    if(!doc)return null;
    if(pending)fail("BUSY");
    if(doc.latest===null){
      drafts.delete(doc.key);
      doc=null;
      return null;
    }
    doc.expected=doc.latest;
    doc.changed=false;
    edit(doc.base);
    return view();
  }
  async function mutate(kind,fields,apply){
    const binding=need();
    if(pending)fail("BUSY");
    writes++;
    const done=Promise.withResolvers();
    pending=done.promise;
    try{
      const result=await post(binding,kind,fields,true);
      await apply?.(result);
      return active===binding?{result}:null;
    }finally{pending=null;done.resolve()}
  }
  async function save(){
    const file=doc??fail("UNBOUND");
    if(file.changed)fail("CHANGED");
    if(!dirty(file))return view();
    const {path,text,expected}=file;
    if(!text.isWellFormed())fail("TEXT_ONLY");
    await mutate("save",{path,text,expected},async()=>{
      file.latest=file.expected=await digest(text);
      file.base=text;
      remember(file);
    });
    return file===doc?view():null;
  }
  return Object.freeze({connect,disconnect,open,refresh,view,edit,revert,save,inspect,edits,
    list:(path="")=>query("list",{path}),history:()=>query("history"),
    status:(jobId,paths)=>query("commandStatus",{jobId,paths}),
    undo:(id,paths)=>mutate("undo",{id,paths}),recover:id=>mutate("recover",{id})});
}

export function resumeSource(rows){
  const superseded=new Set();
  for(const row of rows??[]){
    if(row.resumePath&&!superseded.has(row.resumePath))return row.resumePath;
    // A neighbour editing the same file does not delete our bookmark.
    for(const file of row.state==="pending"?row.paths:row.deleted??[])superseded.add(file);
  }
  return null;
}
