import {modelChoices} from "./conference-models.js";
import {buildDialog,buildScrollingBody} from "./control-dialog.js";
import {buildHeading} from "./control-heading.js";
import {buildList} from "./control-list.js";
import {buildChoice,buildDialogActions,buildListRow,buildStatus,buildTextField} from "./style-central.js";

export function openSeamReview({api,catalog,conversationId,current}){
  const state=catalog.current();
  const link=state?.seams.find(s=>s.conversationId===conversationId);
  if(!link||!current())return;
  const dialog=buildDialog({label:"Independent review",size:"large"});
  const {body,holder}=buildScrollingBody();
  const heading=buildHeading("panel");
  heading.textContent="Independent review";
  const {row,cancel,confirm}=buildDialogActions("Cancel","Review");
  const status=buildStatus();
  const purposes=document.createElement("div");
  purposes.className="mira-action-row";
  for(const [value,title] of [["plan","Plan"],["diff","Changes"],["diagnosis","Diagnosis"]]){
    const choice=buildChoice({type:"radio",row:"option",attributes:{name:"purpose",value}});
    choice.append(title);
    choice.querySelector("input").checked=value==="plan";
    purposes.append(choice);
  }
  const evidence=buildTextField({variant:"resizable",multiline:true,label:"Evidence",placeholder:"Evidence"});
  evidence.rows=6;
  const list=buildList({dense:true,scroll:"medium"});
  const options=[];
  for(const model of modelChoices()){
    const {identity,connection,name}=model;
    const revision=model.provider==="local-runtime"?null:model.revision;
    if(model.provider!=="local-runtime"&&(!Number.isSafeInteger(revision)||revision<0))continue;
    const label=buildListRow("projectChoice");
    const title=document.createElement("span");
    title.className="mira-row__title local-ui-selectable-title";
    title.textContent=connection+" / "+name;
    const box=buildChoice({flush:true});
    label.append(title,box);
    list.append(label);
    options.push({box,label:title.textContent,target:{identity,revision}});
  }
  const controller=new AbortController();
  const {signal}=controller;
  let sent=false;
  const selected=()=>options.filter(item=>item.box.checked);
  function sync(){
    if(sent)return;
    const picked=selected();
    const count=picked.length;
    const local=picked.some(item=>item.target.revision===null);
    for(const {box,target} of options)box.disabled=!box.checked&&(count>=3||local&&target.revision===null);
    const large=new TextEncoder().encode(evidence.value).length>49152;
    status.textContent=!options.length?"Connect a model in Settings to review this material.":
      large?"Shorten the evidence to 48 KiB or less.":
      "Choose up to three models. Each receives only the evidence above. Provider usage may apply.";
    confirm.disabled=!count||count>3||large||!evidence.value.trim();
  }
  evidence.oninput=list.onchange=sync;
  cancel.onclick=()=>dialog.close();
  dialog.onclose=()=>{controller.abort();dialog.remove()};
  confirm.onclick=async()=>{
    if(sent||confirm.disabled||!current())return;
    const chosen=selected();
    const request={kind:"review",conversationId,workspaceId:link.workspaceId,revision:state.revision,
      requestId:crypto.randomUUID(),purpose:purposes.querySelector(":checked").value,
      evidence:evidence.value,reviewers:chosen.map(item=>item.target)};
    sent=true;
    confirm.hidden=true;
    status.textContent="Reviewing…";
    evidence.readOnly=true;
    holder.replaceChildren(evidence);
    try{
      const reply=await api("/_runtime/codeseam/review",{method:"POST",signal,
        headers:{"content-type":"application/json","x-ui-action":"review"},body:JSON.stringify(request)});
      if(!dialog.open||!current())return dialog.close();
      status.textContent="";
      if(chosen.every(({target})=>reply.rows.some(r=>r.identity===target.identity&&
        r.revision===target.revision&&r.status==="complete")))holder.replaceChildren();
      for(const {target,label} of chosen){
        const result=reply.rows.find(r=>r.identity===target.identity&&r.revision===target.revision);
        const title=buildHeading("section");
        title.textContent=label;
        const answer=document.createElement("div");
        if(result?.status==="complete"){
          for(const line of result.answer.split("\n"))answer.append(line,document.createElement("br"));
        }else answer.textContent="No complete review. Check the model connection before starting another review.";
        holder.append(title,answer);
      }
    }catch{
      if(!signal.aborted){
        status.textContent="Review interrupted. Check your model connections before starting another review.";

      }
    }finally{cancel.textContent="Close"}
  };
  sync();
  holder.append(purposes,evidence,list);
  body.append(heading,holder,status,row);
  dialog.append(body);
  document.body.append(dialog);
  dialog.showModal();
}
