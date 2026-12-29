import {buildDialog,buildScrollingBody} from "./control-dialog.js";
import {buildHeading} from "./control-heading.js";
import {buildList} from "./control-list.js";
import {buildButton,buildDialogActions,buildListRow,buildStatus,buildChoice} from "./style-central.js";

// Reader-owned. The Browser can request navigation, never confirm a write.
export function chooseHistory(rows,dirty,signal){
  if(signal.aborted||!rows.length)return null;
  const dialog=buildDialog({label:"Workspace history"});
  const {body,holder}=buildScrollingBody();
  const heading=buildHeading("panel");
  heading.textContent="Workspace history";
  const status=buildStatus();
  const list=buildList({dense:true});
  const {row,cancel,confirm}=buildDialogActions("Go back","Undo selected");
  const pending=rows.filter(entry=>entry.state==="pending");
  const describe=entry=>new Date(entry.at).toLocaleString()+" · "+
    (entry.undoOf?"Undo · ":"")+entry.paths[0]+(entry.paths.length>1?" +"+(entry.paths.length-1):"");
  let result=null;
  function menu(){
    status.textContent=pending.length?"Check interrupted changes first.":"Choose a change to review.";
    confirm.hidden=true;
    cancel.onclick=()=>dialog.close();
    list.replaceChildren();
    for(const entry of pending.length?pending:rows){
      const item=buildListRow("source");
      const button=buildButton("",{variant:"thread"});
      button.textContent=describe(entry);
      button.onclick=()=>select(entry);
      item.append(button);
      list.append(item);
    }
  }
  function select(entry){
    const recover=entry.state==="pending";
    const inputs=[];
    const paths=()=>recover?entry.paths:inputs.filter(input=>input.checked).map(input=>input.value);
    const blocked=!recover&&entry.paths.some(path=>dirty.has(path));
    const sync=()=>{confirm.disabled=!recover&&!paths().length};
    status.textContent=blocked?"Save or revert unsaved edits to include those files.":
      recover?"Check which changes were saved.":entry.state==="partial"?
      "Only saved files are listed. Choose files to undo.":"Choose files to undo.";
    list.replaceChildren();
    for(const path of entry.paths){
      const item=buildListRow("projectChoice");
      const title=document.createElement("span");
      title.className="mira-row__title local-ui-selectable-title";
      title.textContent=path+(dirty.has(path)?" (unsaved changes)":"");
      title.title=path;
      item.append(title);
      if(!recover){
        const input=buildChoice({flush:true});
        input.value=path;
        input.disabled=dirty.has(path);
        input.onchange=sync;
        inputs.push(input);
        item.append(input);
      }
      list.append(item);
    }
    confirm.hidden=false;
    confirm.textContent=recover?"Check interrupted change":"Undo selected";
    confirm.onclick=event=>{
      if(!event.isTrusted||signal.aborted||confirm.disabled)return;
      result={id:entry.id,paths:paths(),recover};
      dialog.close();
    };
    cancel.onclick=menu;
    sync();
    cancel.focus();
  }
  menu();
  holder.append(list);
  body.append(heading,status,holder,row);
  dialog.append(body);
  return new Promise(resolve=>{
    const stop=()=>dialog.close();
    signal.addEventListener("abort",stop,{once:true});
    dialog.onclose=()=>{
      signal.removeEventListener("abort",stop);
      dialog.remove();
      resolve(signal.aborted?null:result);
    };
    document.body.append(dialog);
    dialog.showModal();
  });
}
