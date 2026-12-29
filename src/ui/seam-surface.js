import {createSeamEditor,resumeSource} from "./seam-editor.js";
import {bindThreadReuse} from "./vendor-dom.js";

// Desktop composition owns registration, not the editor. An absent or
// unavailable Browser contributes neither controls nor reserved space.
export const browserExtension=Object.freeze({
  id:"codeseam.browser",
  load:async()=>(await import("./seam-browser.js")).mountBrowser
});

export function createSeamSurface({api,catalog,access,activeId,styleCentral,notify,extension,reconcile,isImported=()=>false,ensureFolder}){
  const editor=createSeamEditor(api,catalog);
  let request;
  bindThreadReuse(catalog.canReuse);
  catalog.subscribe(()=>reconcile());
  const refresh=()=>catalog.refresh().catch(()=>{}); // turn and editor still require a checked binding
  void refresh();
  window.addEventListener("focus",refresh);
  function active(){
    const id=activeId();
    return id && (catalog.membership(id)||isImported(id))?id:null;
  }
  // Filing metadata from an import is not a grant to read a source tree.
  // Reuse the same binding as the editor; linking stays in the workspace menu.
  // Session hints only. Never derive a file from another seam in the same
  // folder. Every actual open still performs the editor's normal Shield read.
  const sources=new Map(), checks=new Map();
  access.onChange(()=>{checks.clear();reconcile()});
  function scope(id){
    const work=catalog.membership(id)?.workspaceId;
    const w=work&&catalog.current()?.workspaces.find(row=>row.id===work);
    return w?.locationId&&w.rootId?JSON.stringify([id,work,w.locationId,w.rootId]):null;
  }
  const hasFolder=(id=active())=>Boolean(scope(id));
  function remember(key,path){
    if(path)checks.delete(key);else checks.set(key,null);
    if(path)sources.set(key,path);else sources.delete(key);
    reconcile();
  }
  async function checkHistory(id,key){
    const ticket=Symbol();
    checks.set(key,ticket);
    const probe=createSeamEditor(api,catalog);
    try{
      if(await probe.connect(id)&&scope(id)===key){
        const rows=await probe.history();
        if(rows&&checks.get(key)===ticket&&scope(id)===key){
          const path=resumeSource(rows);
          const live=path&&await probe.inspect(path);
          if(checks.get(key)!==ticket||scope(id)!==key)return;
          if(live)remember(key,true);
          else if(sources.get(key)===true){sources.delete(key);reconcile()}
        }
      }
    }catch{ /* A denied history read cannot grant access or erase a known association. */ }
    finally{probe.disconnect()}
  }
  function canViewCode(id=active()){
    const key=scope(id);
    if(!key)return false;
    if(id===active()&&access.currentMode()!=="chat"&&!sources.has(key)&&!checks.has(key))void checkHistory(id,key);
    return sources.has(key);
  }
  window.addEventListener("mira-workspace-written",({detail})=>{
    const id=detail?.conversationId,key=scope(id);
    if(key)void checkHistory(id,key);
  });
  async function open(conversationId=active(),path,current=()=>true){
    if(!conversationId)return;
    const from=activeId();
    const ticket=request=Symbol();
    const valid=()=>ticket===request&&from===activeId()&&current();
    if(ensureFolder && !await ensureFolder(conversationId,valid))return;
    if(!valid())return;
    const [{openSeamPane},mountBrowser]=await Promise.all([
      import("./seam-pane.js"),extension?.load().catch(()=>undefined)
    ]);
    if(ticket!==request||from!==activeId()||!current())return;
    const key=scope(conversationId);
    return openSeamPane({editor,conversationId,path,preferred:sources.get(key),styleCentral,mountBrowser,notify,
      rememberSource:file=>{if(key&&scope(conversationId)===key)remember(key,file)}});

  }
  return Object.freeze({active,hasFolder,canViewCode,open:(...args)=>open(...args).catch(notify)});
}
