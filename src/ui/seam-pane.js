import {resumeSource} from "./seam-editor.js";
import {bindCommandOutput} from "./seam-commands.js";
import {chooseHistory} from "./seam-history.js";
import {openReaderContent} from "./reader-pane.js";
import {createSeamBuffer} from "./seam-buffer.js";
import {seamControls,confirmDiscard} from "./seam-controls.js";
import {browserProjections} from "./seam-projections.js";

// The composition root supplies the optional Browser. Its host has no
// workspace mutation methods, model tools, ambient file access or editor.
export async function openSeamPane({editor,rememberSource,preferred,conversationId,path,styleCentral,mountBrowser,notify,signal}){
  if(signal?.aborted)return null;
  let lifetime,cm,controls,field,title,session,ready,dead=false,saving=false,turn=0;
  const fail=error=>{if(!dead)notify(error)};
  const host={
    layout:()=>session?.layout(),
    active:()=>dead?null:editor.view()?.path,
    buffer:()=>cm?.source??"",
    symbols:()=>cm?.symbols()??[],
    jump:(from,to)=>{if(!dead)cm.jump(from,to)},
    location:line=>{if(!dead)controls.result.textContent="Line "+line},
    open,notify:fail
  };
  // The reader mounts the companion before it builds the content. Defer
  // listing until the previous reader has disposed and this binding exists.
  const projections=browserProjections(editor,host,review);
  const whenBound=(action,fallback)=>async(...args)=>{
    await Promise.resolve();
    if(dead||!await ready||dead)return fallback;
    return action(...args);
  };
  const peer=mountBrowser?.(Object.freeze({...host,
    dependencies:whenBound(projections.dependencies,[]),
    changes:whenBound(projections.changes,[]),
    list:whenBound(name=>editor.list(name),null)
  }),styleCentral);
  function sync(message){
    const doc=editor.view();
    controls.save.disabled=saving||!doc?.dirty||doc.changed;
    controls.revert.disabled=saving||!doc?.dirty;
    controls.cancel.disabled=saving;
    controls.find.disabled=!doc;
    field.hidden=!doc;
    controls.result.textContent=message??(doc?.changed?"File changed on disk. Copy your edits before reverting.":
      doc?.dirty?"Unsaved changes.":"");
  }
  function show(doc){
    title.textContent=doc?.path.split("/").at(-1)??"Code";
    title.title=doc?.path??"";
    cm.load(doc?.path??"",doc?.text??"");
    controls.reset();
    sync();
    peer?.changed();
  }
  async function open(name,automatic=false,reload=false){
    if(dead||!name||!await ready||dead)return false;
    if(!reload&&editor.view()?.path===name)return true;
    const ticket=++turn;
    const reading=editor.open(name);
    sync();
    try{
      const doc=await reading;
      if(dead||ticket!==turn||!doc)return false;
      show(doc);
      rememberSource?.(automatic&&preferred===true?true:doc.path);
      return true;
    }catch(error){
      if(!dead&&ticket===turn){
        if(error.message==="MIRA_CODESEAM_MISSING")rememberSource?.(null);
        show(null);if(!automatic)fail(error)
      }
      return false;
    }
  }
  async function review(){
    if(dead||saving)return;
    const ticket=turn;
    const rows=await editor.history();
    if(dead||ticket!==turn||saving)return;
    if(!rows?.length)return sync("No changes yet.");
    const dirty=()=>new Set(editor.edits().map(file=>file.path));
    const action=await chooseHistory(rows,dirty(),lifetime);
    if(!action||dead||saving||ticket!==turn)return;
    const {id,paths,recover}=action;
    const held=dirty();
    if(!recover&&paths.some(path=>held.has(path)))return sync("Save or revert your edits first.");
    saving=true;sync();
    const current=editor.view()?.path;
    let message;
    try{
      if(recover)await editor.recover(id);
      else await editor.undo(id,paths);
      message=recover?"Change checked.":"Changes undone.";
    }catch(error){
      if(error.status===409)message="Files changed. Check Workspace history before trying again.";
      else fail(error);
    }finally{
      saving=false;
      if(!dead){
        if(current&&paths.includes(current)&&ticket===turn){
          const read=editor.open(current);
          sync();
          const doc=await read.catch(error=>{
            if(error.message!=="MIRA_CODESEAM_MISSING")fail(error);
            return null;
          });
          if(!dead&&ticket===turn)show(doc);
        }
        if(!dead){peer?.reset();sync(ticket===turn&&!editor.view()?.changed?message:undefined)}
      }
    }
  }
  async function save(){
    if(saving||dead)return;
    saving=true;sync();
    const ticket=turn,name=editor.view().path;
    try{
      await editor.save();
      if(!dead)peer?.changed();
    }catch(error){
      if(!dead&&ticket===turn&&error.status===409){
        const path=editor.view()?.path;
        if(path){
          const reading=editor.open(path);
          sync();
          let doc;
          try{doc=await reading}catch(readError){notify(readError,name);return}
          if(dead||ticket!==turn||!doc){notify(error,name);return}
          show(doc);
          if(doc.changed||!doc.dirty)return;
        }
      }
      notify(error,name);
    }finally{
      saving=false;
      if(!dead)sync();
    }
  }
  function build(parts){
    const {scroll,signal:life}=parts;
    lifetime=life;
    title=parts.title;
    life.addEventListener("abort",()=>{
      dead=true;
      turn++;
      cm?.destroy();
      editor.disconnect();
    },{once:true});
    ready=editor.connect(conversationId);
    const holder=document.createElement("div");
    holder.className="mira-code-layout mira-page__editor";
    field=document.createElement("div");
    field.className="mira-code-area";
    holder.append(field);scroll.append(holder);
    cm=createSeamBuffer(field,()=>{
      editor.edit(cm.text);
      sync();controls.changed();peer?.changed();
    });
    controls=seamControls(parts,cm,field,peer?null:()=>review().catch(fail));
    window.addEventListener("mira-workspace-written",async event=>{
      if(event.detail?.conversationId!==conversationId || !await ready || dead)return;
      const ticket=turn;
      try{
        const next=await editor.refresh();
        if(dead)return;
        peer?.reset();
        if(ticket!==turn||!next)return;
        if(next.deleted){show(null);rememberSource?.(null)}
        else if(cm.text!==next.text)show(next);
        else sync();
      }catch(error){
        if(!dead&&ticket===turn){show(null);peer?.reset();fail(error)}
      }
    },{signal:life});
    bindCommandOutput(parts,conversationId,editor,{...host,reload:name=>open(name,false,true)});
    async function discard(leave){
      const ticket=turn;
      const doc=editor.view();
      if(doc?.dirty&&!await confirmDiscard(leave,life,doc.changed))return;
      if(dead||ticket!==turn||saving)return;
      const reverted=editor.revert();
      if(leave)session.close();
      else show(reverted);
    }
    controls.cancel.onclick=()=>discard(true).catch(fail);
    controls.revert.onclick=()=>discard(false).catch(fail);
    controls.save.onclick=()=>save().catch(fail);
    sync();
  }
  session=openReaderContent({kind:"code",id:conversationId,title:"Code",status:"Edit",companion:peer,signal,build});
  try{
    const bound=await ready;
    if(dead)return null;
    if(!bound){session.close();notify(Error("MIRA_CODESEAM_UNBOUND"));return null}
    const automatic=!path;
    if(automatic&&turn===0&&typeof preferred==="string")path=preferred;
    else if(automatic&&turn===0){
      // History is a hint, not a prerequisite for using the file browser.
      const rows=await editor.history().catch(()=>null);
      if(dead)return null;
      if(rows)path=resumeSource(rows);
    }
    if(path&&turn===0)await open(path,automatic);
    if(!dead)peer?.refresh();
    return dead?null:session;
  }catch(error){
    if(!dead){session.close();notify(error)}
    return null;
  }
}
