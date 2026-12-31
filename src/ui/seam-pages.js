import {projectCreationMarkup,renderCreationChoices} from "./project-editor.js";
import {creationFields,styleForm} from "./control-form.js";
import {addDescriptionGuide} from "./persona-description.js";
import {prepareTests} from "./seam-commands.js";
import {openSeamReview} from "./seam-reviews.js";
import {taskMembership,isCodingTranscript,restoreSeamFiling} from "./seam-membership.js";
import {buildList} from "./control-list.js";
import {mountSeamNavigation} from "./seam-navigation.js";
import {mountSeamActions} from "./seam-actions.js";
import {createSeamReviewData} from "./seam-review-data.js";
import {workspaceHeading} from "./management-title-menu.js";
import {annotateHeading} from "./annotation-hosts.js";
import {buildButton,buildListRow,mountEditorSettingsButton,dropdownItem} from "./style-central.js";
import {styleActionButton} from "./control-button.js";
import {renderProjectThreadList} from "./project-thread-list.js";
import {openReaderThread,collapseActiveReader} from "./reader-pane.js";
import {openProjectDocument} from "./project-documents.js";

export function createSeamPage(uiHtml){
  const page=document.createElement("section");
  page.hidden=true;
  page.id="local-ui-codeseam-page";
  page.className="mira-page mira-page--workspace local-ui-management-page";
  page.innerHTML=`<div class="mira-dialog__body mira-page__shell--conversation local-ui-project-panel">
    ${workspaceHeading(uiHtml,{title:"Workspaces",about:"Workspaces",helpId:"local-ui-codeseam-help",info:false})}
    <div class="mira-form__sections local-ui-project-settings"></div></div>`;
  mountEditorSettingsButton(page);
  return page;
}

export function mountCodeSeam({page,confirmManagedDeletion,api,ui,uiHtml,catalog,coding,sidebarProjects,navigationUi,
  restoreComposerContext,inConversation=()=>page.hidden,prepareNewThread,openCodingImport,showManagementPage,savedWorkspace,actions,allThreadRecords,
  readThreadSnapshot,openConversationId,styleCentral,configureMenuSurface,positionRowMenu,
  showAppMessage,openExportFormat,reportSession}){
  const sections=page.querySelector(".mira-form__sections");
  const heading=page.querySelector("h2");
  const settings=page.querySelector(".local-ui-management-title-menu");
  const gear=settings.querySelector("button");
  const menu=settings.querySelector('[role="menu"]');
  const loadItems=createSeamReviewData({catalog,readThreadSnapshot,allThreadRecords});
  const notify=error=>showAppMessage(error?.message==="MIRA_CODESEAM_STALE"
    ?"The workspace changed. Open it again to see the latest changes."
    :"Open Workspaces and check the workspace folder before trying again.");
  const run=action=>()=>Promise.resolve().then(action).catch(notify);
  const creation=mountSeamActions({catalog,ui,api,prepareNewThread,openCodingImport,notify,openWorkspace,afterImport:async taskId=>{
    await Promise.all([catalog.refresh(),readThreadSnapshot({catalogueOnly:true})]);
    const task=catalog.current().tasks.find(row=>row.id===taskId);
    if(task)openRecord("tasks",task);
  }});
  const closeMenus=except=>{
    for(const popup of page.querySelectorAll('[role="menu"]')){
      if(popup===except)continue;
      popup.hidden=true;
      popup.parentElement.querySelector('[aria-expanded]')?.setAttribute("aria-expanded","false");
    }
  };
  gear.onclick=()=>{
    const open=menu.hidden;
    closeMenus();
    menu.hidden=!open;
    gear.setAttribute("aria-expanded",String(open));
  };
  document.addEventListener("pointerdown",event=>{
    if(!page.hidden&&!event.target.closest(".local-ui-management-title-menu,.local-ui-project-thread-row"))closeMenus();
  });
  page.addEventListener("keydown",e=>{if(e.key==="Escape")closeMenus()});
  let intent=0,opening;
  function present(kind,id,title,options,record,composer=false){
    closeMenus();
    intent++;
    collapseActiveReader();
    savedWorkspace.render({dialog:page,form:sections});
    page.querySelector(".local-ui-project-create")?.remove();
    sections.hidden=false;
    sections.replaceChildren();
    page.dataset.seamKind=kind;
    page.dataset.seamId=id;
    heading.textContent=title;
    annotateHeading(heading,kind==="tasks"?"task":"workspace",record);
    settings.hidden=!options.length;
    menu.replaceChildren(...options.map(([label,fn])=>dropdownItem(label,{variant:"action",action:()=>{
      closeMenus();run(fn)();
    }})));
    configureMenuSurface(menu);
    showManagementPage(page,null,composer);
    if(composer)document.documentElement.dataset.localUiProjectComposer="true";
  }
  function panel(){
    const node=document.createElement("section");
    node.className="mira-form__panel mira-list--section";
    sections.append(node);
    return node;
  }
  function row(parent,label,open){
    const item=buildListRow("source");
    const title=buildButton("",{variant:"thread"});
    const name=document.createElement("span");
    name.textContent=label;
    title.append(name);
    const link=styleActionButton(buildButton(ui("common.open")),"text");
    title.onclick=link.onclick=run(open);
    item.append(title,link);
    parent.append(item);
  }
  function tasksList(host,records){
    const list=buildList({className:"local-ui-knowledge-open-list local-ui-pane-list",dense:true});
    for(const task of records)row(list,task.name,()=>openTask(task.id));
    if(!records.length)list.append(styleCentral.createRightPaneElement("empty-state",{tag:"p",
      text:page.dataset.seamKind==="workspaces"?"No tasks in this workspace yet.":"No tasks yet.",className:"local-ui-info-text"}));
    host.append(list);
  }
  function linked(task){
    const ids=new Set(catalog.current().seams.filter(s=>!task||
      (s.workspaceId===task.workspaceId&&s.taskId===task.id)).map(s=>s.conversationId));
    return allThreadRecords().filter(r=>(ids.has(r.id)||(!task&&isCodingTranscript(r.metadata)))&&r.hasConversation);
  }
  function seamList(host,task,recent=false){
    const list=buildList({className:"local-ui-project-thread-list local-ui-pane-list",scroll:"tall",dense:true});
    host.append(list);
    const live=id=>{collapseActiveReader();openConversationId(id,"general")};
    const owner=task?.id??(recent?"recent":"allSeams");
    const authorised=id=>!page.hidden && host.isConnected && linked(task).some(r=>r.id===id);
    renderProjectThreadList(host,owner,{
      actions,emptyText:task?"No seams in this task yet.":"No seams yet.",allThreadRecords:()=>recent?linked(task).slice(0,10):linked(task),threadInProject:()=>true,ui,
      openConversationId:live,canViewCode:coding.canViewCode,openCode:id=>coding.open(id,undefined,()=>authorised(id)&&!host.hidden),closeProjectThreadMenus:closeMenus,
      configureMenuSurface,positionRowMenu,readThreadSnapshot,
      createRightPaneElement:styleCentral.createRightPaneElement,enrolRightPane:styleCentral.enrolRightPane,
      openReaderThread:(record,opts)=>openReaderThread(record,{...opts,projectId:null,
        scope:["tasks",owner],onOpen:()=>{if(authorised(record.id))live(record.id)},
        onBuildReport:(passages,thread,{title,branch,share,signal}={})=>{
          if(!authorised(record.id))return;
          if(share)return reportSession.shareReader({title,signal,thread,authorised:()=>authorised(record.id)},passages);
          return reportSession.openReport(record.id,null,{passages,title,branch});
        }}),
      choices:[["Export","save"],["Share","share"]],
      selectionAction:async(_,action,records)=>{
        if(!records.every(r=>authorised(r.id)))return;
        try{
          await openProjectDocument({project:{name:task?.name??"Recent Seams",id:"general"},
            records,snapshot:readThreadSnapshot,openExportFormat,share:action==="share"});
        }catch(error){await showAppMessage(error.message)}
      }
    });
  }
  function deleteAction(item,id){
    const task=item==="task";
    return {label:ui("common.delete"),run:run(async()=>{
      const state=catalog.current(), current=intent;
      const record=(task?state.tasks:state.workspaces).find(row=>row.id===id);
      if(!record||!await confirmManagedDeletion(record.name)||intent!==current)return;
      const workspaceId=task?record.workspaceId:id;
      const change=task?{kind:"removeTask",workspaceId,taskId:id}:{kind:"removeWorkspace",workspaceId};
      await catalog.change(change,undefined,state.revision);
      if(intent!==current||page.hidden)return;
      const {seamKind:kind,seamId:shown}=page.dataset;
      if(kind==="all"&&task)return showTasks();
      if(task && (kind==="tasks"&&shown===id || kind==="workspaces"&&shown===workspaceId)){
        if(state.workspaces.some(w=>w.id===workspaceId&&w.filed!==false))openWorkspace(workspaceId);
        else showTasks();
      }else if(!task && (shown===id || kind==="tasks"&&state.tasks.some(t=>t.id===shown&&t.workspaceId===id))){
        showTasks();
      }
    })};
  }
  function openRecord(kind,record,composer=false){
    if(!record)return;
    const task=kind==="tasks";
    const id=task?record.workspaceId:record.id;
    const start=()=>creation.start(id,task?record.id:null);
    const create=()=>newTask(id);
    const folder=()=>creation.chooseFolder(id);
    present(kind,record.id,record.name,[[task?ui("navigation.newSeam"):"New task",task?start:create],
      ...(task?[["Import coding threads",()=>creation.importThreads(gear,record.id)]]:[]),
      ["Choose workspace folder",folder],[ui("common.delete"),deleteAction(task?"task":"workspace",record.id).run]],record,composer);
    const main=panel(),sources=panel(),add=panel();
    if(task)seamList(main,record);
    else tasksList(main,catalog.current().tasks.filter(t=>t.workspaceId===id&&t.filed!==false));
    const root=catalog.current().workspaces.find(w=>w.id===id);
    const files=buildList({className:"local-ui-source-list local-ui-pane-list",dense:true});
    sources.append(files);
    row(files,root.locationId?"Workspace folder":"Choose workspace folder",folder);
    let populate;
    if(task)populate=taskMembership({panel:add,task:record,catalog,allThreadRecords,uiHtml,notify,
      done:changed=>changed?openTask(record.id):select("seams")});
    else populate=taskMembership({panel:add,workspace:record,catalog,uiHtml,notify,
      done:changed=>changed?openWorkspace(id):select("tasks")});
    const first=task?"seams":"tasks";
    const select=savedWorkspace.render({dialog:page,form:main,kind,record,
      panels:{[first]:[main],sources:[sources],add:[add]},coding:{loadItems,openTask},
      onSelect:name=>{main.hidden=name!==first;if(name==="add")populate?.()}});
    select(first);
  }
  async function openTask(id){
    // A second task click supersedes an unfinished lookup. Never interrupt
    // the vendor once it has started creating and linking a conversation.
    const ticket=++intent;
    const current=()=>ticket===intent;
    const previous=opening;
    // Its caller owns any error; a failed previous task cannot veto this click.
    if(previous)await previous.catch(()=>{});
    if(!current())return;
    const state=catalog.current();
    const task=state?.tasks.find(t=>t.id===id);
    if(!task)return;
    if(!state.workspaces.find(w=>w.id===task.workspaceId)?.locationId)return openRecord("tasks",task);
    const route=location.hash,visible=!page.hidden;
    const pending=opening=creation.start(task.workspaceId,id,true,
      ()=>current()&&route===location.hash&&(!visible||!page.hidden));
    let draft;
    try{draft=await pending}finally{if(opening===pending)opening=null}
    if(!current())return;
    if(!draft||location.hash!=="#/chat/"+draft||catalog.membership(draft)?.taskId!==id)return;
    restoreComposerContext(draft);
    openRecord("tasks",task,true);
  }
  function openWorkspace(id){openRecord("workspaces",catalog.current()?.workspaces.find(w=>w.id===id))}
  async function newTask(workspaceId){
    const id=workspaceId??await creation.selectWorkspace();
    if(!id)return;
    const state=catalog.current();
    const workspace=state?.workspaces.find(w=>w.id===id);
    if(!workspace)return;
    const available=new Set(state.seams.filter(s=>s.workspaceId===id&&s.taskId===null).map(s=>s.conversationId));
    const threads=allThreadRecords().filter(r=>available.has(r.id)&&r.hasConversation);
    present("newTask",id,"New task",[]);
    sections.hidden=true;
    sections.insertAdjacentHTML("beforebegin",projectCreationMarkup(uiHtml,ui,true));
    const form=styleForm(sections.previousElementSibling);
    form.hidden=false;
    const required=creationFields(form,ui);
    addDescriptionGuide(form.elements.summary,ui,"project");
    renderCreationChoices(form,[["portfolios",[workspace]],["threads",threads]],styleCentral.enrolRightPaneElement,id);
    const cancel=form.querySelector(".local-ui-create-cancel");
    const save=form.querySelector(".local-ui-save");
    const taskId=crypto.randomUUID();
    const errorStatus=form.querySelector(".local-ui-project-error");
    form.elements.name.oninput=()=>{errorStatus.textContent=""};
    const active=()=>form.isConnected&&!page.hidden;
    async function resume(state){
      if(!state?.tasks.some(t=>t.id===taskId&&t.workspaceId===id))return false;
      if(active()){
        if(state.workspaces.find(w=>w.id===id)?.rootId!==workspace.rootId)openWorkspace(id);
        else await openTask(taskId);
      }
      return true;
    }
    cancel.onclick=event=>{
      event.preventDefault();
      if(save.disabled)return;
      const back=document.querySelector(".local-ui-history-controls button");
      if(back&&!back.disabled)back.click();else openWorkspace(id);
    };
    form.onsubmit=async event=>{
      event.preventDefault();
      if(save.disabled||!required.validate())return;
      const values=new FormData(form);
      cancel.disabled=save.disabled=true;
      try{
        const current=await catalog.refresh();
        if(!form.isConnected||page.hidden)return;
        const owner=current.workspaces.find(w=>w.id===id);
        if(await resume(current))return;
        if(!owner||owner.name!==workspace.name)
          throw Error("MIRA_CODESEAM_STALE");
        const name=values.get("name").trim();
        if(current.tasks.some(t=>t.workspaceId===id&&t.name===name)){
          errorStatus.textContent="Choose a different task name.";
          form.elements.name.select();
          return;
        }
        let stale=false;
        for(const input of form.querySelectorAll('[name="threadIds"]:checked')){
          if(!current.seams.some(row=>row.workspaceId===id&&row.taskId===null&&row.conversationId===input.value)){
            input.checked=false;
            input.disabled=true;
            input.dispatchEvent(new Event("change",{bubbles:true}));
            stale=true;
          }
        }
        if(stale)throw Error("MIRA_CODESEAM_STALE");
        const next=await catalog.change({kind:"task",taskId,name,summary:values.get("summary").trim(),
          workspaceId:id,filed:values.has("portfolioIds"),conversationIds:values.getAll("threadIds")},undefined,current.revision)
          .catch(async error=>{
            // A lost response must not cause a second creation or lose the form.
            const readback=await catalog.refresh().catch(()=>null);
            if(!readback?.tasks.some(t=>t.id===taskId))throw error;
            return readback;
          });
        if(!await resume(next))throw Error("MIRA_CODESEAM_STALE");
      }catch(error){if(form.isConnected&&!page.hidden)notify(error)}
      finally{cancel.disabled=save.disabled=false}
    };
    form.elements.name.focus();
  }
  function showRecent(all=false){
    if(!catalog.current())return;
    present(all===true?"allSeams":"recent","",all===true?"All Seams":"Recent Seams",[]);
    seamList(panel(),null,all!==true);
  }
  function showTasks(){
    present("all","","Tasks",[["New task",()=>newTask()]]);
    tasksList(panel(),catalog.current().tasks);
  }
  function restore({kind,id}){
    if(!catalog.current())return;
    if(kind==="recent"||kind==="allSeams")return showRecent(kind==="allSeams");
    if(kind==="all")return showTasks();
    if(kind==="newTask")return newTask(id);
    if(kind==="tasks")return openTask(id);
    if(kind==="workspaces")return openWorkspace(id);
  }
  const hasSource=()=>inConversation()&&Boolean(coding.active?.())&&coding.hasFolder?.()!==false;
  const navigation=mountSeamNavigation({deleteAction,sidebarProjects,navigationUi,catalog,openWorkspace,createWorkspace:creation.createWorkspace,
    importTask:creation.importThreads,openTask,createTask:run(()=>newTask()),showTasks:run(async()=>{await catalog.refresh();showTasks()}),
    options:[
      {label:ui("navigation.newSeam"),run:()=>creation.start()},
      {label:"Choose workspace folder",visible:()=>inConversation()&&Boolean(coding.active?.())&&coding.hasFolder?.()===false,
        run:run(()=>{
          const id=coding.active();
          if(id&&inConversation())return ensureFolder(id,()=>inConversation()&&coding.active()===id);
        })},
      {label:"Project files",visible:hasSource,run:()=>hasSource()&&coding.open()},
      {label:"Run tests",visible:hasSource,run:()=>inConversation()&&prepareTests(coding)},
      {label:"Independent review",visible:hasSource,run:()=>{
        const conversationId=coding.active();
        openSeamReview({api,catalog,conversationId,current:()=>inConversation()&&coding.active()===conversationId});
      }},
      ...["Coordinator only","Local worker"].map((label,index)=>({label,
        visible:()=>hasSource()&&catalog.workerEnabled(coding.active())!==Boolean(index),
        run:()=>catalog.toggleWorker(coding.active())}))
    ]});
  async function ensureFolder(id,valid){
    let state=await catalog.refresh();
    if(!valid())return false;
    if(!catalog.membership(id)){
      const record=allThreadRecords().find(r=>r.id===id)?.metadata;
      if(!isCodingTranscript(record))return false;
      if(record.miraImport?.app==="mira"&&record.miraSeam?.workspace){
        // Older imports retained the labels but never filed the conversations.
        const job=record.miraImport.jobId;
        const group=job?allThreadRecords().filter(r=>r.metadata?.miraImport?.jobId===job &&
          r.metadata.miraSeam?.workspace?.id===record.miraSeam.workspace.id)
          .map(r=>({...r.metadata,id:r.id})):[{...record,id}];
        await restoreSeamFiling(catalog,group);
      }else{
        const workspaceId=await creation.selectWorkspace(true);
        if(!workspaceId||!valid()||catalog.membership(id))return false;
        await catalog.change({kind:"link",conversationId:id,workspaceId,taskId:null},undefined,catalog.current().revision);
      }
      state=catalog.current();
    }
    const workspaceId=catalog.membership(id)?.workspaceId;
    if(!valid()||!workspaceId)return false;
    return Boolean(coding.hasFolder(id) ||
      await creation.chooseFolder(workspaceId,state,valid));
  }
  return {showRecent,restore,ensureFolder,refreshMenu:navigation.refresh};
}
