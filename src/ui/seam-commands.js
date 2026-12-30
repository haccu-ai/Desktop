import {buildButton,buildTextField,buildDialogActions,buildStatus} from "./style-central.js";
import {buildDialog,buildScrollingBody} from "./control-dialog.js";
import {buildHeading} from "./control-heading.js";

// Leave dispatch, attachments, cancellation and tool admission to the real composer.
export function prepareTests(coding){
  const draft=document.querySelector("form.conversation-chat-form textarea");
  const id=coding.active();
  if(!id||!draft?.getClientRects().length||draft.disabled||draft.readOnly)return;
  draft.focus();
  if(id!==coding.active()||document.activeElement!==draft||draft.value||draft.form.querySelector('[data-local-ui-dictating="true"]'))return;
  draft.value="Run the relevant tests on isolated copies of the saved workspace files without applying changes. Report the result and any failing file and line numbers.";
  draft.dispatchEvent(new Event("input",{bubbles:true}));
  if(id===coding.active())void coding.open(id);
}

// Keep output local to this reader lifetime. No file name from command output
// can navigate outside the explicit input list. Opening still requires Shield.
export function bindCommandOutput({signal,footer},conversationId,editor,host){
  const button=buildButton("Output",{variant:"action"});
  button.hidden=true;
  footer.append(button);
  let latest,dialog,paint;
  const retired=new Set();
  const receive=(detail,final)=>{
    if(!detail||detail.conversationId!==conversationId||typeof detail.callId!=="string")return;
    if(!final&&(!Number.isInteger(detail.progress)||detail.progress<1||detail.progress>128||
       typeof detail.text!=="string"||detail.text.length>2048||!["stdout","stderr"].includes(detail.stream)))return;
    if(final&&(!Array.isArray(detail.paths)||!detail.paths.length||detail.paths.length>128||
       detail.paths.some(p=>typeof p!=="string"||!p||p.length>4096)||
       !/^[a-f0-9]{64}$/.test(detail.jobId)||!detail.result))return;
    if(retired.has(detail.callId))return;
    if(latest?.id!==detail.callId){
      if(latest)retired.add(latest.id);
      if(retired.size>128)retired.delete(retired.values().next().value);
      latest={id:detail.callId,text:"",at:0};
    }
    if(latest.done)return;
    if(final){
      const {stdout,stderr,outputTruncated}=detail.result;
      latest.text=[stdout,stderr].filter(Boolean).join("\n").slice(-32768);
      Object.assign(latest,{done:true,stale:detail.stale===true,publicationRejected:detail.publicationRejected===true,
        truncated:outputTruncated,paths:detail.paths,jobId:detail.jobId});
    }else{
      if(detail.progress<=latest.at)return;
      latest.at=detail.progress;
      latest.text=(latest.text+detail.text).slice(-32768);
    }
    button.hidden=false;
    paint?.();
  };
  window.addEventListener("mira-command-progress",e=>receive(e.detail,false),{signal});
  window.addEventListener("mira-command-result",e=>receive(e.detail,true),{signal});
  signal.addEventListener("abort",()=>dialog?.close(),{once:true});
  button.onclick=()=>{
    if(dialog||!latest||signal.aborted)return;
    dialog=buildDialog({label:"Test output",size:"large"});
    const {body,holder}=buildScrollingBody();
    const title=buildHeading("panel");
    title.textContent="Test output";
    const {row,cancel}=buildDialogActions("Close");
    const status=buildStatus();
    const output=buildTextField({variant:"resizable",multiline:true,label:"Output"});
    output.readOnly=true;
    output.rows=12;
    const links=document.createElement("div");
    links.className="mira-action-row";
    cancel.onclick=()=>dialog.close();
    dialog.onclose=()=>{dialog.remove();dialog=paint=null};
    holder.append(output,links);
    body.append(title,status,holder,row);
    dialog.append(body);
    document.body.append(dialog);
    dialog.showModal();
    const session=dialog;
    paint=async()=>{
      const item=latest;
      const follow=output.scrollHeight-output.scrollTop-output.clientHeight<8;
      output.value=item.text;
      if(follow)output.scrollTop=output.scrollHeight;
      links.replaceChildren();
      status.textContent=item.done?"Checking saved files…":"Output so far";
      if(!item.done)return;
      const receipt=await editor.status(item.jobId,item.paths).catch(()=>null);
      if(signal.aborted||session!==dialog||item!==latest)return;
      if(!receipt){status.textContent="Could not verify this run. Check the reply in the seam.";return}
      const changed=item.stale||receipt.stale||!receipt.matchesInputs||editor.edits().some(d=>item.paths.includes(d.path));
      status.textContent=(item.publicationRejected||receipt.publicationRejected?"Not completed":receipt.status==="complete"?receipt.exitCode===0?"Completed":"Failed":"Not completed")+
        (changed?" · Files changed since this run.":"")+(item.truncated?" · Last part of output shown.":"");
      if(changed)return;
      const seen=new Set();
      for(const line of item.text.split("\n")){
        const match=/^(.{1,4096}?):([1-9][0-9]{0,7})(?=[:\s]|$)/.exec(line.trim());
        if(!match||!item.paths.includes(match[1])||seen.has(match[0]))continue;
        seen.add(match[0]);
        const link=buildButton("",{variant:"action"});
        link.textContent=match[0];
        link.onclick=async()=>{
          if(item!==latest||signal.aborted)return;
          link.disabled=true;
          const loaded=await host.reload(match[1]);
          if(signal.aborted||session!==dialog||item!==latest)return;
          if(!loaded){link.disabled=false;return}
          const checked=await editor.status(item.jobId,item.paths).catch(()=>null);
          if(signal.aborted||session!==dialog||item!==latest)return;
          if(!checked?.matchesInputs||checked.stale||host.active()!==match[1]||
              editor.edits().some(d=>item.paths.includes(d.path))){
            status.textContent="Files changed. Run the tests again.";
            links.replaceChildren();
            return;
          }
          session.close();
          const lines=host.buffer().split("\n"),n=Number(match[2]);
          if(n>lines.length)return;
          const end=lines.slice(0,n).join("\n").length;
          host.jump(end-lines[n-1].length,end);
        };
        links.append(link);
        if(seen.size===8)break;
      }
    };
    void paint();
  };
}
