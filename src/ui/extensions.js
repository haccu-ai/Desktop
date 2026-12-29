import {buildDialog} from "./control-dialog.js";
import {buildHeading} from "./control-heading.js";
import {buildList} from "./control-list.js";
import {buildButton,buildDialogActions,buildListRow,buildStatus} from "./style-central.js";

function trustPackage(ui,proposal){
  const label=proposal.name+" "+proposal.version;
  const dialog=buildDialog({label,size:"compact"});
  const panel=document.createElement("div");
  panel.className="mira-dialog__body mira-dialog__body--message";
  const heading=buildHeading("panel");
  heading.textContent=label;
  const source=buildStatus();
  source.textContent=proposal.source;
  const warning=document.createElement("p");
  warning.className="mira-prose--warning";
  warning.textContent=ui("extensions.warning");
  const {row,cancel,confirm}=buildDialogActions(ui("common.cancel"),ui("extensions.trust"),{surface:"message"});
  cancel.onclick=()=>dialog.close();
  confirm.onclick=()=>dialog.close("trust");
  panel.append(heading,source,warning,row);
  dialog.append(panel);
  document.body.append(dialog);
  return new Promise(resolve=>{
    dialog.onclose=()=>{dialog.remove();resolve(dialog.returnValue==="trust")};
    dialog.showModal();
    cancel.focus();
  });
}

export function createExtensionSettings({api,ui}){
  const section=document.createElement("section");
  section.className="mira-stack mira-stack--offset local-ui-right-pane-subsection";
  const heading=buildHeading("section",{className:"local-ui-right-pane-subheading"});
  heading.textContent=ui("extensions.title");
  const help=buildStatus();
  help.textContent=ui("extensions.help");
  const pick=buildListRow("addLocation");
  pick.textContent=ui("extensions.pick");
  pick.onclick=()=>request("pick");
  const list=buildList({className:"local-ui-pane-list mira-stack"});
  const error=buildStatus({tone:"error",collapse:true});
  section.append(heading,help,pick,list,error);
  let revision,busy=false;
  function display(state){
    revision=state.revision;
    list.replaceChildren();
    for(const item of state.packages){
      const row=buildListRow("protectedLocation");
      const name=document.createElement("span");
      name.className="mira-card__label local-ui-pane-list-item-label";
      name.textContent=item.name+" "+item.version;
      name.title=item.source;
      const actions=document.createElement("span");
      actions.className="mira-card__actions--inline";
      for(const kind of [item.loaded?"stop":"load","remove"]){
        const button=buildButton(ui(kind==="remove"?"common.remove":"extensions."+kind),{variant:"action"});
        button.onclick=()=>request(kind,{id:item.id});
        actions.append(button);
      }
      row.append(name);
      if(item.loaded || state.noTools===item.id){
        const inventory=buildStatus();
        inventory.textContent=ui("mcp.toolsHeading")+": "+item.toolCount;
        row.append(inventory);
      }
      row.append(actions);
      list.append(row);
    }
    globalThis.__miraExtensionRelays?.(state.packages.filter(item=>item.loaded && item.toolCount));
  }
  const send=(kind,fields)=>api("/_runtime/pi-packages",{method:"POST",
    headers:{"content-type":"application/json","x-ui-action":kind},
    body:JSON.stringify(kind==="list"?{kind}:{kind,revision,...fields})});
  async function request(kind,fields){
    if(busy)return;
    busy=true;
    section.inert=true;
    error.textContent="";
    try{
      if(kind!=="list" && revision===undefined)display(await send("list"));
      let state=await send(kind,fields);
      if(state.proposed){
        revision=state.revision;
        if(!await trustPackage(ui,state.proposed))return;
        state=await send("approve",{token:state.proposed.token});
      }
      display(state);
    }catch(reason){
      // Reconcile from the owner. Never repeat a start or a tool call.
      try{
        display(await send("list"));
        if(reason.status===409 || kind==="list")return;
      }catch{revision=undefined}
      error.textContent=ui(reason.status===422?"extensions.folder":"extensions.stopped");
    }finally{
      section.inert=false;
      busy=false;
    }
  }
  return {section,refresh:()=>request("list")};
}
