import {styleForm,creationFields} from "./control-form.js";
import {addDescriptionGuide} from "./persona-description.js";
import {buildDialog,buildScrollingBody} from "./control-dialog.js";
import {buildHeading} from "./control-heading.js";
import {buildList} from "./control-list.js";
import {buildButton,buildDialogActions,buildListRow,textFieldMarkup,descriptionFieldMarkup} from "./style-central.js";
import {chooseSeamFolder} from "./seam-folder.js";
import {openCodingThread} from "./vendor-dom.js";

function ask(ui,title,build,save,size){
  const dialog=buildDialog({label:title,size});
  const {body,holder}=buildScrollingBody();
  const heading=buildHeading("panel");
  heading.textContent=title;
  const {row,cancel,confirm}=buildDialogActions(ui("common.cancel"),save);
  cancel.onclick=()=>dialog.close();
  body.append(heading,holder,row);
  dialog.append(body);
  let choice=null;
  build(holder,value=>{choice=value;dialog.close()},confirm);
  return new Promise(resolve=>{
    dialog.onclose=()=>{dialog.remove();resolve(choice)};
    document.body.append(dialog);
    dialog.showModal();
  });
}

export function nameWorkspace(ui){
  return ask(ui,"New workspace",(holder,choose,save)=>{
    const form=document.createElement("form");
    form.className="mira-form--new local-ui-create-form";
    form.noValidate=true;
    form.innerHTML=`<label><span>Workspace name<span class="mira-field__required" aria-hidden="true">*</span></span>${textFieldMarkup({}, {name:"name",maxlength:"80",required:"",autofocus:""})}</label>
      ${descriptionFieldMarkup({id:"local-ui-workspace-description",label:"Description",required:true,attributes:{name:"summary",maxlength:"1000",rows:"5"}})}`;
    styleForm(form);
    const required=creationFields(form,ui);
    addDescriptionGuide(form.elements.summary,ui,"portfolio");
    form.onsubmit=e=>{
      e.preventDefault();
      if(required.validate())choose({name:form.elements.name.value.trim(),summary:form.elements.summary.value.trim()});
    };
    save.onclick=()=>form.requestSubmit();
    holder.append(form);
  },ui("common.save"),"large");
}

export function pickRecord(ui,label,records){
  return ask(ui,label,(holder,choose)=>{
    const list=buildList({dense:true});
    for(const record of records){
      const row=buildListRow("source");
      const name=buildButton("",{variant:"thread"});
      name.textContent=record.name;
      name.onclick=()=>choose(record.id);
      row.append(name);
      list.append(row);
    }
    holder.append(list);
  });
}

export function mountSeamActions({catalog,ui,api,prepareNewThread,openCodingImport,afterImport,notify,openWorkspace}){
  let busy=false;
  function exclusive(action){
    return async(...args)=>{
      if(busy)return;
      busy=true;
      try{return await action(...args)}
      catch(error){notify(error)}
      finally{busy=false}
    };
  }
  async function folder(workspaceId,stateAtOpen,valid=()=>true){
    const before=stateAtOpen??await catalog.refresh();
    const locationId=await chooseSeamFolder({api,ui});
    if(!locationId||!valid())return false;
    const state=await catalog.change({kind:"location",workspaceId,locationId},undefined,before.revision);
    const row=state.workspaces.find(w=>w.id===workspaceId);
    if(row?.locationId!==locationId)throw Error("MIRA_CODESEAM_STALE");
    return state;
  }
  async function create(){
    const values=await nameWorkspace(ui);
    if(!values)return null;
    const before=await catalog.refresh();
    const after=await catalog.change({kind:"workspace",...values},undefined,before.revision);
    const added=after.workspaces.filter(w=>!before.workspaces.some(old=>old.id===w.id));
    if(after.revision!==before.revision+1||added.length!==1||added[0].name!==values.name)
      throw Error("MIRA_CODESEAM_STALE");
    return added[0].id;
  }
  async function selectWorkspace(explicit=false){
    const workspaces=(await catalog.refresh()).workspaces.filter(w=>w.filed!==false);
    if(!workspaces.length)return create();
    if(!explicit&&workspaces.length===1)return workspaces[0].id;
    return pickRecord(ui,"Choose workspace",workspaces);
  }
  // Like Projects, remember only a route, never copy the draft or its attachments.
  const drafts=new Map();
  const start=exclusive(async(workspaceId,taskId=null,forPage=false,current=()=>true)=>{
    const route=location.hash;
    const id=workspaceId??await selectWorkspace();
    if(!id)return;
    const state=await catalog.refresh();
    if(!current())return;
    const workspace=state.workspaces.find(w=>w.id===id);
    if(!workspace)throw Error("MIRA_CODESEAM_STALE");
    const bound=workspace.locationId?state:await folder(id,state);
    if(!bound)return;
    const store=globalThis.__miraReplyHistory;
    const draft=taskId&&drafts.get(taskId);
    if(forPage&&draft){
      const link=catalog.membership(draft);
      if(link?.taskId===taskId&&link.workspaceId===id){
        const saved=await store.chat(draft);
        if(!current()||route!==location.hash||bound.revision!==catalog.current()?.revision)return;
        if(saved&&!saved.currNode){
          prepareNewThread();
          if(store.active()?.id!==draft||location.hash!=="#/chat/"+draft)await store.open(draft);
          return draft;
        }
      }
    }
    if(!current()||(forPage&&route!==location.hash))return;
    prepareNewThread();
    const created=await openCodingThread(catalog,{workspaceId:id,taskId,revision:bound.revision});
    if(taskId)drafts.set(taskId,created);
    return created;
  });
  const createWorkspace=exclusive(async()=>{
    const id=await create();
    if(!id)return;
    await folder(id);
    openWorkspace(id);
  });
  const importThreads=exclusive(async (control,taskId)=>{
    const id=await ask(ui,"Import coding threads",(holder,choose)=>{
      const buttons=document.createElement("div");
      buttons.className="mira-action-row";
      for(const [key,label] of [["claudecode","Claude Code"],["codex","Codex"]]){
        const button=buildButton(label,{variant:"action"});
        button.onclick=()=>choose(key);
        buttons.append(button);
      }
      holder.append(buttons);
    });
    if(id)await openCodingImport(id,control,taskId,afterImport);
  });
  return Object.freeze({start,createWorkspace,importThreads,chooseFolder:exclusive(folder),selectWorkspace:exclusive(selectWorkspace)});
}
