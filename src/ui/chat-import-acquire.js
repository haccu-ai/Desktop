import {sourceChoices} from "./chat-import-panels.js";
import {buildEditorStack,buildChoice,buildList,reflectBulkChoice,toggleBulkRows,fileDropMarkup} from "./style-central.js";
import {longDate,withoutZeros} from "./chat-import-backup.js";

// Every file under what was dropped or chosen, with the path it has inside a dropped folder.
export async function filesOf(transfer, signal) {
  const out = [];
  const read = async start => {
    signal?.throwIfAborted();
    let abort;
    try {
      return await new Promise((resolve, reject) => {
        abort = () => reject(signal.reason);
        signal?.addEventListener("abort", abort, { once: true });
        start(resolve, reject);
      });
    } finally { signal?.removeEventListener("abort", abort); }
  };
  const walk = async (entry, base) => {
    if (entry.isFile) { const file = await read((resolve, reject) => entry.file(resolve, reject)); out.push({ path: `${base}${entry.name}`, file }); return; }
    const reader = entry.createReader();
    for (;;) {
      const batch = await read((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      for (const child of batch) await walk(child, `${base}${entry.name}/`);
    }
  };
  const entries = [...(transfer.items ?? [])].map((item) => item.webkitGetAsEntry?.()).filter(Boolean);
  if (entries.length) { for (const entry of entries) await walk(entry, ""); return out; }
  return [...(transfer.files ?? [])].map((file) => ({ path: file.webkitRelativePath || file.name, file }));
}

// An empty native backup is not an unrecognised third-party chat export.
export async function prepareInput(files, { state, panel, text, say, host, check, resetInput }) {
  const empty = state.group === "backupFile" && files.length === 1 && files[0].file.size === 0;
  if (!empty && !state.preview?.manifest) return true;
  const old = state.job;
  resetInput(state);
  if (old) await host.cancel(old);
  check();
  if (!empty) return true;
  panel.show([{ name: files[0].path, text: text("reason.empty") }], null);
  say(text("backupFile.empty"), true);
  return false;
}

// D7, D11, D21. These pages choose one source for the existing job and grid.
export function createAcquisitionPages({failure,ask,ui,readManifest,guided,run,host,store,text,button,panels,show,previous,reading,ensureJob,say,proceed,showRequest,accept,finish,appOf,
  createRightPaneElement,createRightPaneField,createRightPaneAction,attachSecretToggle}) {
  const stack=()=>buildEditorStack(createRightPaneElement);
  const back=()=>button(text("wizard.back"),"action",previous);
  const next=(fn,disabled=false)=>button(text("wizard.next"),"primary",fn,disabled);
  const field=(key,placeholder,type="text")=>{
    const input=createRightPaneField(placeholder?text(placeholder):"",type);
    input.setAttribute("aria-label",text(key));input.autocomplete="off";
    const control=document.createElement("span");
    control.append(input);
    if(type==="password") attachSecretToggle(input,control);
    return {input,element:panels.fieldRow(key,input,type==="password"?control:input)};
  };
  async function send(route,body,searching=false) {
    return reading(async(state,signal,check)=>{
      if(searching) say(text("program.searching"));
      await ensureJob(state,signal);check();
      const progress=row=>{
        check();
        say(row.preparing?text("progress.preparing"):text("progress.reading",{n:[row.file,row.total]}));
      };
      const expected=body.ids && body.app;
      const action=host.acquire(state.job,route,body,signal,route==="site/signin"?progress:undefined);
      body=null;
      const result=await action;
      check();say("");
      if(result.ready) {
        state.acquired=!result.supplied;
        const preview=await host.scan(state.job,signal);check();
        if(preview.none || (expected && preview.app!==expected)) throw {text:"file.none"};
        const states=await store.compare(preview.chats.filter(c=>c.conversationId));check();
        Object.assign(state,{preview,states,group:result.supplied?state.group:state.phase});
      }
      return result;
    });
  }
  function site(app) {
    const element=stack(),address=field("site.address","site.placeholder","url");
    element.append(panels.paragraph(text("site.text")),address.element);
    const go=next(async()=>{
      const origin=address.input.value.trim(),result=await send("site",{origin});
      if(!result) return;
      if(result.reason==="site.secureOnly") return say(text(result.reason),true);
      if(!result.software) {showFile();say(text(result.reason));return;}
      run().origin=origin;
      if(!result.signIn) {await showRequest(app);say(text("site.noPassword"));return;}
      signIn(app,result.name);
    },true);
    address.input.oninput=()=>{go.disabled=!address.input.value.trim();};
    show("site","site.title",{element},[back()],[go],{narrow:true});
  }
  function signIn(app,name) {
    const element=stack(),email=field("signin.email","signin.emailPlaceholder","email"),secret=field("signin.password",null,"password");
    element.append(panels.paragraph(text("signin.text",{site:name})),email.element,secret.element);
    const clear=()=>{secret.input.value="";go.disabled=true;};
    const use=createRightPaneAction(text("signin.useFile"),{surface:"text"});
    use.onclick=()=>{clear();return showRequest(app);};
    element.append(use);
    let verifiedJob=run().job;
    const go=next(async()=>{
      // Back or Abort disposed of the previous job, including its verified origin.
      if(!run().job||run().job!==verifiedJob) {
        const probe=await send("site",{origin:run().origin});
        if(!probe?.signIn||probe.name!==name) {clear();return previous();}
        verifiedJob=run().job;
      }
      const result=send("site/signin",{origin:run().origin,email:email.input.value.trim(),password:secret.input.value});
      clear();
      const reply=await result;
      if(reply?.reason) return say(text(reply.reason,{App:name}),true);
      if(reply?.ready) proceed();
    },true);
    secret.input.oninput=email.input.oninput=()=>{go.disabled=!email.input.value.trim()||!secret.input.value;};
    show("signin","signin.title",{element,values:{site:name},clear},[back()],[go],{narrow:true});
  }
  function options(element,items,initial,name,onChange) {
    const list=buildList({className:"local-ui-pane-list",dense:true});
    for(const item of items) {
      const input=buildChoice({type:"radio",attributes:{name,"aria-label":item.label}});
      input.checked=item===initial;
      input.onchange=()=>onChange(item,input);
      list.append(panels.row(item.label,item.detail??"",[input]));
    }
    element.append(list);
  }
  async function take(app,account) {
    const r=await send("local/take",{app:app.id,account});
    if(!r) return;
    if(r.reason==="program.busy") {
      say(text(r.reason,{App:app.label}),true);
      const retry=run().frame.right.at(-1);
      retry.textContent=text("program.tryAgain");
      return;
    }
    if(r.reason) {await showRequest(app);say(text(r.reason,{App:app.label}),true);return;}
    if(r.ready) return proceed();
    accounts(app,r.accounts);
  }
  function accounts(app,rows) {
    const element=stack();
    element.append(panels.paragraph(text("account.text",{App:app.label})));
    const items=rows.map(row=>({id:row.id,label:row.name,detail:withoutZeros(row.at?text("account.meta",{date:longDate(row.at),n:row.chats}):text("account.meta",{n:row.chats}).split(" · ").at(-1))}));
    let selected=items[0];
    options(element,items,selected,"import-account",item=>{selected=item;});
    show("account","account.title",{element},[back()],[next(()=>take(app,selected.id))]);
  }
  async function program() {
    const element=stack(),go=next(()=>{},true);
    show("program","program.title",{element},[back()],[go]);
    const r=await send("local",{},true);
    if(!r) return;
    const apps=r.apps.map(a=>run().apps.find(item=>item.id===a.id));
    let selected=apps.length===1?apps[0]:null;
    const browse={label:text("program.folder")};
    const holder=document.createElement("div");holder.innerHTML=fileDropMarkup("","");
    const picker=holder.querySelector("input");picker.webkitdirectory=true;
    element.append(panels.paragraph(text(apps.length?"program.found":"program.none")),picker);
    let radio;
    options(element,[...apps,browse],selected,"import-program",(item,input)=>{
      selected=item;go.textContent=text("wizard.next");go.disabled=item===browse;
      if(item===browse) {radio=input;picker.click();}
    });
    picker.oncancel=()=>{radio.checked=false;selected=null;go.disabled=true;};
    picker.onchange=()=>{go.disabled=!picker.files.length;};
    go.disabled=!selected;
    go.onclick=()=>selected===browse?showFile(null,"file",{files:[...picker.files]}):take(selected);
  }
  async function find(app,replace=false) {
    const state=run();
    if(replace&&state.job) {
      await host.cancel(state.job).catch(()=>{});
      if(run()!==state) return;
      Object.assign(state,{job:null,preview:null,selection:null,files:[],states:null});
      const button=state.frame.right.at(-1);
      if(button) button.disabled=true;
    }
    const r=await send("local/take",{app:app.id,inspect:true},true);
    if(!r) return;
    const group=app.guide.request;
    if(r.reason==="program.busy") {
      const retry=button(text("program.tryAgain"),"primary",()=>{previous().then(()=>find(app));});
      show(group,group+".title",{element:stack()},[back()],[retry]);
      say(text(r.reason,{App:app.label}),true);
      return;
    }
    if(!r.summary) {
      if (replace && state.phase === group && state.frame.panel.retry) {
        state.frame.panel.retry.remove();
        state.frame.panel.show([]);
        if (!r.reason) state.frame.panel.showMissing();
        if (r.reason) say(text(r.reason,{App:app.label}),true);
        return;
      }
      await showRequest(app,!r.reason);
      if(r.reason) say(text(r.reason,{App:app.label}),true);
      return;
    }
    const element=stack(),list=buildList({className:"local-ui-pane-list",dense:true});
    list.append(panels.row(app.label,withoutZeros(text(group+".foundMeta",{n:[r.summary.workspaces,r.summary.chats]}))));
    element.append(panels.paragraph(text(group+".found")),list);
    show(group,group+".title",{element},[back()],[next(()=>r.accounts.length>1?accounts(app,r.accounts):take(app,r.accounts[0].id))]);
  }
  function sessions(app) {
    const element=stack(),list=buildList({className:"local-ui-pane-list",dense:true});
    const search=createRightPaneField(ui("overview.searchThreads"),"search");
    search.setAttribute("aria-label",ui("overview.searchThreads"));
    const all=buildChoice(),file=button(text("program.folder"),"action",()=>showFile({app:app.id},"coding"));
    let rows=[],shown=[],listed;
    const picked=()=>rows.filter(row=>row.input.checked);
    const go=next(async()=>{
      if(!rows.length) return load();
      const result=await send("local/take",{app:app.id,ids:picked().map(row=>row.id)});
      if(result?.ready) return proceed();
      // A failed scan may already own staged files. Return to a fresh,
      // unchecked list only on an explicit retry, not after Cancel.
      const state=run();
      if (state?.phase!=="sessions") return;
      const job=state.job;
      Object.assign(state,{job:null,acquired:false,preview:null});
      if(job) await host.cancel(job).catch(()=>{});
      if(run()===state && state.phase==="sessions"){
        rows=[];draw();
        go.disabled=false;go.textContent=text("program.tryAgain");
      }
    },true);
    const sync=()=>{
      const count=picked().length;
      reflectBulkChoice(all,shown.filter(row=>row.input.checked).length,shown.length);
      go.disabled=!count;
      go.textContent=text("wizard.next")+(count?" ("+count+")":"");
    };
    const draw=()=>{
      const query=search.value.trim().toLocaleLowerCase();
      shown=rows.filter(row=>row.match.includes(query));
      list.replaceChildren(...shown.map(row=>row.element));
      sync();
    };
    async function load() {
      rows=[];draw();
      const result=await send("local/take",{app:app.id,inspect:true},true);
      if(run()?.phase!=="sessions") return;
      if(!result?.threads){go.disabled=false;go.textContent=text("program.tryAgain");return;}
      listed=run().job;
      rows=result.threads.map(({id,title,project,modified})=>{
        const detail=[project,longDate(modified)].filter(Boolean).join(" · ");
        const input=buildChoice({attributes:{"aria-label":title}});
        input.onchange=sync;
        const element=panels.row(title,detail,[input]);
        element.title=title+" · "+detail;
        return {id,input,element,match:(title+" "+project).toLocaleLowerCase()};
      });
      if(!rows.length) say(text("program.none"));
      draw();
    }
    all.onchange=()=>{toggleBulkRows(shown,row=>row.input.checked,(row,on)=>{row.input.checked=on;});sync();};
    search.oninput=draw;
    element.append(panels.paragraph(text("coding.select")),search,panels.row(app.label,"",[all]),list);
    const watch=()=>{
      const controller=new AbortController();
      queueMicrotask(()=>{if(!controller.signal.aborted && (!listed||listed!==run().job)) void load();});
      return controller;
    };
    show("sessions","coding.title",{element,watch},run().phase?[back(),file]:[file],[go]);
  }
  function showSource() {
    const choices = sourceChoices(run().apps, ui);
    let go;
    const panel = panels.source(choices, () => { go.disabled = false; });
    go = next(() => {
      const choice=panel.selected(),app=appOf(choice?.app);
      if (app?.getExport?.transcript) return sessions(app);
      return choose(choice,app);
    }, true);
    show("source", "source.title", panel, [button(text("wizard.cancel"), "action", finish)], [go]);
  }

  // "A file I already have", or the Import row's "From a backup file", which has no first page to go back to (D1).
  function showFile(choice, group = "file", supplied) {
    let go;
    const panel = panels.file({ onFiles: (files) => accept(files, panel, go), group });
    if (group === "coding") panel.transcriptApp = choice.app;
    go = next(() => proceed(), true);
    show("file", `${group}.title`, panel, run().phase ? [back()] : [], [go], { narrow: group === "backupFile" && "short" });
    run().group = group;
    if(supplied) void accept(supplied,panel,go);
  }

  function choose(choice,app) {
    if(choice.id==="program") return program();
    if(choice.id==="site"||app?.routes.includes("site")) return site(app??run().apps.find(a=>a.routes.includes("site")));
    if(app?.guide?.discover) {
      const group=app.guide.request;
      const routes=["local","export"].map(id=>({id,label:text(group+"."+id)}));
      const panel=panels.source(routes,()=>{go.disabled=false;});
      const go=next(()=>panel.selected().id==="local"?find(app):showRequest(app),true);
      return show("discoveryChoice",group+".title",panel,[back()],[go],{narrow:true});
    }
    return app?.guide?.request?showRequest(app):showFile(choice);
  }
  function feedback(panel,preview) {
    const app=run().apps.find(a=>a.id===preview.app);
    panel.retry?.remove();
    if(!app?.guide?.again||!preview.inputs.some(i=>i.reason==="reason.cantRead")) return;
    const retry=stack(),action=createRightPaneAction(text(app.guide.find),{surface:"text"});
    action.onclick=()=>find(app,true);
    retry.append(panels.paragraph(text(app.guide.again)),action);
    panel.element.append(retry);panel.retry=retry;
  }
  async function showDownload(guide) {
    const info = await readManifest();
    if (!info) return;
    const panel = panels.download({ guide, cards: info.cards, downloads: info.downloads, failure,
      choosePart: (index, file) => reading(async (state, signal, check) => {
        await host.choosePart(state.job, index, file, signal);
        check(); (state.manualParts ??= new Map()).set(index, file);
        say(""); return true;
      }), openLink: index => guided((job, signal) => host.manifestLink(job, index, signal, panel.automatic())) });
    const next = button(text("wizard.next"), "primary", async () => {
      const ready = await reading(async (state, signal, check) => {
        const checked = await host.manifestCheck(state.job, null, check, signal, panel.automatic());
        check();
        panel.showCheck(checked);
        say("");
        if (checked.missing.length || checked.needsChoice.length) return false;
        const preview = await host.scan(state.job, signal);
        check();
        const states = await store.compare(preview.chats.filter(chat => chat.conversationId));
        check();
        if (panel.automatic() && !state.manualParts?.size && !await ask(text(`${guide.download}.found`, { n: checked.found.length }), ui("common.ok"))) return false;
        check();
        Object.assign(state, { preview, states, downloaded: true });
        return true;
      });
      if (ready) proceed();
    });
    show(guide.download, `${guide.download}.title`, panel, [button(text("wizard.back"), "action", previous)], [next]);
  }
  return {showSource,showFile,sessions,accounts,feedback,showDownload};

}
