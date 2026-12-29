import {buildStatus,buildButton,buildChoice,buildTextField} from "./style-central.js";
import {buildMatchNav} from "./reader-footer.js";
import {createMessageDialog} from "./dialogs.js";

export function confirmDiscard(leave,signal,conflict){
  const key="mira-seam-discard-"+(leave?"cancel":"revert");
  try{if(!conflict&&localStorage.getItem(key)==="true")return true}catch{}
  const dialog=createMessageDialog(k=>k==="common.cancel"?"Go back":k==="common.ok"?"OK":"Do not show this message again");
  dialog.id="local-ui-seam-discard";
  dialog.setAttribute("aria-label",leave?"Cancel":"Revert changes");
  dialog.querySelector(".mira-dialog__message").textContent=leave?
    "Cancel will undo all changes since the last save.":
    "This will undo changes since the last save. Click OK to continue or Go back to cancel changes.";
  const remember=dialog.querySelector(".local-ui-message-dialog-remember");
  remember.hidden=conflict;
  if(conflict)dialog.querySelector(".mira-dialog__message").textContent=
    "The file changed on disk. Choose OK to discard your edits, or Go back to keep them.";
  const choice=buildChoice();
  remember.querySelector("input").replaceWith(choice);
  const back=dialog.querySelector(".local-ui-message-dialog-cancel");
  return new Promise(resolve=>{
    const stop=()=>dialog.close();
    signal.addEventListener("abort",stop,{once:true});
    back.onclick=stop;
    dialog.querySelector(".local-ui-message-dialog-accept").onclick=()=>dialog.close("ok");
    dialog.onclose=()=>{
      signal.removeEventListener("abort",stop);
      dialog.remove();
      const ok=!signal.aborted&&dialog.returnValue==="ok";
      if(ok&&!conflict&&choice.checked)try{localStorage.setItem(key,"true")}catch{}
      resolve(ok);
    };
    document.body.append(dialog);
    dialog.showModal();
    back.focus();
  });
}

export function seamControls({actions,footer,signal},cm,field,history){
  const save=buildButton("Save changes",{variant:"primary"});
  const cancel=buildButton("Cancel",{variant:"action"});
  const revert=buildButton("Revert changes",{variant:"action"});
  actions.className="mira-action-row mira-action-row--end local-ui-reader-actions";
  if(history){
    const button=buildButton("Workspace history",{variant:"action"});
    button.onclick=history;
    actions.append(button);
  }
  actions.append(cancel,revert,save);
  const find=buildTextField({placeholder:"Find",label:"Find",type:"search"});
  const slot=document.createElement("div"),result=buildStatus({tag:"span",className:"mira-heading__meta"});
  result.classList.add("mira-heading__meta--end","mira-status--inline");
  footer.replaceChildren(find,slot,result);
  footer.hidden=false;
  let hits=[],at=0,nav;
  function locate(i,scroll=true){
    at=hits.length?(i+hits.length)%hits.length:0;
    nav?.set(at);
    cm.highlight(hits[at],scroll);
  }
  function search(preserve=false){
    hits=cm.matches(find.value);
    nav=null;
    slot.replaceChildren();
    if(hits.length){
      nav=buildMatchNav(hits.length,[find.value],locate);
      slot.append(nav.element);
    }else if(find.value)slot.textContent="0/0";
    locate(preserve?Math.min(at,hits.length-1):0,!preserve);
  }
  find.oninput=()=>search();
  find.onkeydown=e=>{
    if(e.key==="Escape"){
      e.preventDefault();e.stopPropagation();
      find.value="";search();field.querySelector(".cm-content")?.focus();
    }else if(e.key==="Enter"&&hits.length){
      e.preventDefault();locate(at+(e.shiftKey?-1:1));
    }
  };
  document.addEventListener("keydown",e=>{
    if(e.defaultPrevented||find.disabled||!footer.getClientRects().length||document.querySelector("dialog[open]"))return;
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="f"){
      e.preventDefault();find.focus();find.select();
    }
  },{signal});
  return {save,cancel,revert,find,result,reset(){find.value="";search()},
    changed(){if(find.value)queueMicrotask(()=>{if(!signal.aborted)search(true)})}};
}
