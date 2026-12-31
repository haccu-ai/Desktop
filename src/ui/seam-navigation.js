import {buildConversationStart} from "./navigation-markup.js";
import {iconMarkup} from "./icons.js";
import {sidebarCollectionMarkup,dropdownItem,buildMenuButton} from "./style-central.js";
import {closeSidebarMenus} from "./navigation.js";

// Compose before wireSidebarMenus so the ordinary group owner handles
// opening, positioning and dismissal. Only this group's records differ.
export function mountSeamNavigation({
  sidebarProjects,navigationUi,catalog,openWorkspace,createWorkspace,options,openTask,createTask,showTasks,importTask,deleteAction
}){
  const literal=text=>text;
  const area=document.createElement("section");
  area.className="mira-nav-section mira-nav-section--divided local-ui-codeseam-section";
  sidebarProjects.append(area);
  const action=run=>()=>{closeSidebarMenus();run()};
  // Standalone seams and active-conversation tools belong to neither collection.
  const row=document.createElement("div");
  row.className="mira-nav-section__heading local-ui-sidebar-group-heading";
  const start=buildConversationStart(options[0].label,"viewCode");
  start.dataset.localUiSidebarHint="navigation.newSeamHint";
  start.addEventListener("click",action(options[0].run));
  const trigger=buildMenuButton({surface:"group",label:"Seam options"});
  const popup=document.createElement("div");
  popup.className="local-ui-sidebar-group-menu";
  popup.setAttribute("role","menu");popup.hidden=true;
  const tools=options.slice(1);
  for(const {label,run,visible} of tools){
    const button=dropdownItem(label,{variant:"action"});
    button.addEventListener("click",action(()=>run(button)));
    if(visible){
      button.hidden=true;
      trigger.addEventListener("click",()=>{button.hidden=!visible()});
    }
    popup.append(button);
  }
  function refresh(){
    const hidden=!tools.some(option=>!option.visible || option.visible());
    if(trigger.hidden!==hidden)trigger.hidden=hidden;
    if(hidden&&!popup.hidden)closeSidebarMenus();
  }
  refresh();
  row.append(start,trigger,popup);area.append(row);
  function collection(spec,records,open,create,overview){
    area.insertAdjacentHTML("beforeend",sidebarCollectionMarkup({...spec,
      icon:iconMarkup(spec.icon,{className:"mira-icon--category local-ui-collection-category-icon"})
    },literal,literal));
    const group=area.lastElementChild;
    group.querySelector(".local-ui-collection-nav").classList.add(
      "local-ui-sidebar-item","mira-nav-row--primary","local-ui-sidebar-primary-row","mira-nav-row--split");
    const toggle=group.querySelector(".local-ui-collection-toggle-button");
    const link=group.querySelector(".local-ui-sidebar-link");
    const list=group.querySelector(".local-ui-sidebar-submenu");
    const menu=group.querySelector(".local-ui-sidebar-group-menu");
    menu.querySelector("[data-add]").addEventListener("click",action(create));
    let signature;
    function render(){
      const rows=records();
      const next=JSON.stringify(rows.map(row=>[row.id,row.name]));
      if(next===signature)return;
      signature=next;
      navigationUi.setCollectionToggleState(toggle,rows.length>0);
      list.hidden=toggle.getAttribute("aria-expanded")!=="true";
      list.replaceChildren(...rows.map(({id,name})=>{
        const visit=()=>open(id);
        return navigationUi.createSidebarSuboption({name,onOpen:visit,
          actions:[{label:"Open",run:visit},...(spec.item==="task"?[{label:"Import coding threads",run:row=>importTask(row,id)}]:[]),
            deleteAction(spec.item,id)]});
      }));
    }
    function activate(){
      closeSidebarMenus();
      render();
      navigationUi.activateCollectionNavigation(toggle,()=>{
        if(overview)return overview();
        const first=records()[0];
        if(first)open(first.id);
        else create();
      },render);
    }
    toggle.addEventListener("click",activate);
    link.addEventListener("click",overview ? action(overview) : activate);
    render();
    return catalog.subscribe(render);
  }
  const workspaces=collection({group:"codeseam", hint:"navigation.workspacesHint",item:"workspace",open:"Open workspaces",title:"Workspaces",
    options:"Workspace options",add:"New workspace",icon:"portfolios"},
    ()=>catalog.current()?.workspaces.filter(w=>w.filed!==false)??[],openWorkspace,createWorkspace);
  const tasks=collection({group:"tasks", hint:"navigation.tasksHint",item:"task",open:"Open tasks",title:"Tasks",
    options:"Task options",add:"New task",icon:"projects"},
    ()=>catalog.current()?.tasks??[],openTask,createTask,showTasks);
  return Object.assign(()=>{workspaces?.();tasks?.()},{refresh});
}
