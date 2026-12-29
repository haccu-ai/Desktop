import {buildDialog,buildScrollingBody} from "./control-dialog.js";
import {buildHeading} from "./control-heading.js";
import {buildList} from "./control-list.js";
import {buildButton,buildDialogActions,buildListRow,buildStatus} from "./style-central.js";

// Shield owns picker and admission. Its response is a whole snapshot, not
// a selected ID: never infer the choice by diffing two lists of locations.
export function chooseSeamFolder({api,ui}){
  const label="Choose workspace folder";
  const dialog=buildDialog({label});
  const {body,holder}=buildScrollingBody();
  const heading=buildHeading("panel");
  heading.textContent=label;
  const status=buildStatus({collapse:true});
  const list=buildList({className:"local-ui-pane-list mira-stack"});
  const pick=buildListRow("addLocation");
  pick.textContent=ui("protectedLocations.add");
  const {row,cancel}=buildDialogActions(ui("common.cancel"));
  holder.append(pick,status,list);
  body.append(heading,holder,row);
  dialog.append(body);
  document.body.append(dialog);
  const life=new AbortController();
  const {signal}=life;
  async function refresh(choose){
    if(pick.disabled)return;
    pick.disabled=true;
    list.inert=true;
    status.textContent="";
    try{
      const request=choose?{method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify({action:"pick"})}:{};
      const state=await api("/_runtime/host-locations",{...request,signal});
      if(!dialog.open)return;
      if(state.error)throw Error("unavailable");
      list.replaceChildren();
      for(const location of state.locations){
        if(!location.included||location.status!=="available")continue;
        const item=buildListRow("protectedLocation");
        const button=buildButton("",{variant:"thread"});
        button.title=button.textContent=location.displayPath;
        button.onclick=()=>{if(!list.inert)dialog.close(location.id)};
        item.append(button);
        list.append(item);
      }
    }catch{
      if(!signal.aborted)status.textContent=ui("protectedLocations.loadError");
    }finally{
      pick.disabled=false;
      list.inert=false;
    }
  }
  pick.onclick=()=>refresh(true);
  cancel.onclick=()=>dialog.close();
  return new Promise(resolve=>{
    dialog.onclose=()=>{
      life.abort();
      dialog.remove();
      resolve(dialog.returnValue||null);
    };
    dialog.showModal();
    void refresh(false);
  });
}
