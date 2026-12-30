// First-party Browser extension. UI only: no editor instance, model, filesystem, write or permission APIs.
import {createBrowserTree} from "./seam-browser-tree.js";
import {buildHeading,buildButton,buildDropdownChevron} from "./style-central.js";
import {iconMarkup} from "./icons.js";

export function mountBrowser(host,{createRightPaneElement}) {
  const files=document.createElement('div');
  files.id='local-ui-browser-pane';files.className='mira-page mira-page--overlay mira-page--reader mira-stack mira-stack--editor';
  files.setAttribute('role','navigation');files.setAttribute('aria-label','Browser pane');
  const toggle=buildButton('',{variant:'icon'});toggle.id='local-ui-browser-toggle';toggle.setAttribute('aria-controls',files.id);
  let browserMode='Project files',outlineTimer,outlined=null,disposed=false,epoch=0,opening=0;
  const model=createBrowserTree({list:path=>host.list(path),onChange:()=>{if(browserMode==='Project files')render()}});
  const fail=error=>{if(!disposed)host.notify(error)};
  const guard=action=>async()=>{if(disposed)return;try{await action()}catch(error){fail(error)}};
  const visible=()=>!disposed&&!files.hidden&&files.isConnected;
  const listed=path=>model.rows().some(row=>row.path===path);
  function paintToggle(){
   toggle.setAttribute('aria-expanded',String(!files.hidden));
   toggle.setAttribute('aria-label','Browser pane');toggle.title='Browser pane';
   toggle.innerHTML=iconMarkup(files.hidden?'expandSidebar':'collapseSidebar',{size:'toolbar'});
  }
  paintToggle();
  toggle.onclick=guard(()=>{files.hidden=!files.hidden;epoch++;paintToggle();host.layout();return show()});

  const controls=document.createElement('div'),branch=document.createElement('div');
  controls.className='mira-action-row mira-action-row--tools mira-page__heading';branch.className='mira-card-group';
  const browserHeading=buildHeading('section');
  const shell=document.createElement('div'),body=document.createElement('div'),foot=document.createElement('div');
  shell.className='mira-page__shell mira-page__shell--reading mira-stack local-ui-reader-shell';
  body.className='mira-page__scroll local-ui-reader-body mira-stack mira-stack--editor';
  foot.className='mira-page__footer local-ui-reader-footer';
  body.append(browserHeading,branch);shell.append(controls,body,foot);files.append(shell);
  const views={
   'Project files':'projectFiles',
   'Symbols':'codeOutline',
   'Dependencies':'codeDependencies',
   'Changes':'codeChanges'
  };
  for(const [title,shape] of Object.entries(views)){
   const control=buildButton('',{variant:'roundel',className:'mira-button--selectable'});
   control.title=control.dataset.localUiTooltip=title;
   control.setAttribute('aria-label',title);
   control.innerHTML=iconMarkup(shape,{size:'toolbar'});
   control.onclick=guard(()=>{browserMode=title;return show()});
   control.dataset.view=title;controls.append(control);
  }
  function line(parent,name,go,children=false,depth=0){
   const row=createRightPaneElement('line-item',{className:'mira-nav-row mira-nav-row--tree mira-nav-row--flush'+(depth?' mira-card--level-'+Math.min(2,depth):'')});
   const target=buildButton(name,{className:'mira-nav-row__label'});
   target.title=name;target.onclick=go;
   row.onclick=event=>{if(event.target===row)target.click()};
   if(children)row.append(children);
   row.append(target);parent.append(row);return target;
  }
  function note(text){
   const element=document.createElement('div');element.textContent=text;branch.append(element);
  }
  function outlineFor(active,text){
   if(!active)return [];
   let items=model.symbols(active,text);
   if(!items.length){items=host.symbols();model.setSymbols(active,text,items)}
   return items;
  }
  function showSymbols(parent,items,file,text,depth=0){
   for(const item of items){
    const jump=guard(()=>{
     if(file!==host.active()||text!==host.buffer()||text.slice(item.from,item.to)!==item.label.replace(/\(\)$/,''))return render();
     host.jump(item.from,item.to);host.location(item.line);
    });
    line(parent,item.label,jump,false,depth).title=item.label+' · '+item.line;
    if(item.children.length)showSymbols(parent,item.children,file,text,depth+1);
   }
  }
  async function openFile(path){
   if(!listed(path))return render();
   const turn=++opening;
   if(path!==host.active()&&!(await host.open(path)))return;
   if(disposed||turn!==opening||path!==host.active())return;
   outlined=path;return render();
  }
  function toggleFolder(path){
   if(!listed(path))return render();
   const state=model.state(path);
   if(state&&state.status!=='error')model.collapse(path);
   else return model.expand(path);
  }
  function renderFiles(active,text,items,focus){
   const root=model.state('');
   if(!root)return;
   if(root.status!=='ready')return note(root.status==='loading'?'Loading…':'Choose Project files to try again.');
   const rows=model.rows();
   if(!rows.length)note('No files.');
   for(const {path,name,kind,depth,expanded,status} of rows){
    const folder=kind==='directory',current=!folder&&path===active;
    const hasSymbols=current&&items.length>0,isOpen=folder?expanded:hasSymbols&&outlined===path;
    const open=guard(()=>folder?toggleFolder(path):openFile(path));
    const expander=buildButton('',{variant:'icon'});
    expander.classList.add('mira-button--expand');expander.dataset.expandable='true';
    expander.setAttribute('aria-label',name);
    if(folder||hasSymbols){
     expander.append(buildDropdownChevron(!isOpen));
     expander.setAttribute('aria-expanded',String(isOpen));
     expander.onclick=folder?open:guard(()=>{
      if(path!==host.active())return render();
      outlined=outlined===path?null:path;return render();
     });
    }else{expander.disabled=true;expander.hidden=true;expander.setAttribute('aria-hidden','true')}
    const b=line(branch,name,open,expander,depth);
    b.title=path;
    if(focus?.path===path)(focus.expand?expander:b).focus({preventScroll:true});
    if(current)b.parentElement.setAttribute('aria-current','page');
    if(folder||hasSymbols)b.setAttribute('aria-expanded',String(isOpen));
    if(hasSymbols&&isOpen)showSymbols(branch,items,active,text,depth+1);
    if(folder&&status==='loading')note('Loading '+name+'…');
    if(folder&&status==='error')note('Select '+name+' to try again.');
    if(folder&&model.state(path)?.truncated)note('Listing of '+name+' is truncated.');
   }
   if(root.truncated)note('Listing is truncated.');
  }
  async function render(){
   clearTimeout(outlineTimer);
   if(!visible())return;
   const ticket=++epoch,mode=browserMode;
   try{
    const active=host.active(),text=active?host.buffer():'';
    const items=outlineFor(active,text);
    const kinds=new Set(items.map(row=>row.kind));
    const labels=['class','object','function'].filter(k=>kinds.has(k)).map(k=>k==='class'?'classes':k+'s');
    const caption=labels.length?new Intl.ListFormat('en-GB').format(labels).replace(/^./,c=>c.toUpperCase()):'Code outline';
    const outline=controls.querySelector('[data-view="Symbols"]');
    outline.title=outline.dataset.localUiTooltip=caption;outline.setAttribute('aria-label',caption);
    controls.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.view===mode)));
    const target=document.activeElement;
    const focus=branch.contains(target)&&target.hasAttribute('aria-expanded')?
      {path:target.parentElement.lastElementChild.title,expand:target.hasAttribute('data-expandable')}:null;
    browserHeading.textContent=mode==='Symbols'?caption:mode;branch.replaceChildren();
    if(mode==='Symbols')return showSymbols(branch,items,active,text);
    if(mode==='Project files')return renderFiles(active,text,items,focus);
    const entries=await (mode==='Changes'?host.changes():host.dependencies());
    if(ticket!==epoch||!visible())return;
    const moved=()=>host.active()!==active||(active?host.buffer():'')!==text;
    if(moved())return changed();
    for(const {label,go} of entries)line(branch,label,guard(()=>ticket!==epoch||moved()?render():go()));
    if(mode==='Changes'&&!entries.length)note('No changes yet.');
   }catch(error){if(ticket===epoch)fail(error)}
  }
  function show(){
   if(!visible())return;
   if(browserMode==='Project files'&&model.state()?.status!=='ready')return model.expand('');
   return render();
  }
  function changed(){
   clearTimeout(outlineTimer);epoch++;
   if(visible())outlineTimer=setTimeout(render,150);
  }
  return {toggle,element:files,changed,
   refresh(){model.setSymbols('',null,[]);outlined=host.active();return show()},
   reset(){if(disposed)return;epoch++;opening++;outlined=null;model.reset();return show()},
   suspend(){clearTimeout(outlineTimer);epoch++;opening++},
   dispose(){disposed=true;epoch++;opening++;clearTimeout(outlineTimer);model.dispose();toggle.remove();files.remove()}};
}
