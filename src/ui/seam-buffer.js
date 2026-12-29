import {
  SearchQuery,EditorState,StateEffect,StateField,EditorView,Decoration,keymap,lineNumbers,
  highlightActiveLine,highlightActiveLineGutter,syntaxHighlighting,HighlightStyle,syntaxTree,
  ensureSyntaxTree,bracketMatching,javascript,defaultKeymap,history,historyKeymap,invertedEffects,tags
} from './seam-vendor.generated.js';

const mark=StateEffect.define();
const hit=StateField.define({
  create:()=>Decoration.none,
  update(value,tr){
    for(const effect of tr.effects)if(effect.is(mark))return effect.value;
    return tr.docChanged?Decoration.none:value;
  },
  provide:f=>EditorView.decorations.from(f)
});
// Let CodeMirror own undo grouping. Only record the separator map when it
// changes, not another stack of full document snapshots.
const restore=StateEffect.define();
const endings=StateField.define({
  create:()=>({bom:'',seps:[],eol:'\n'}),
  update(value,tr){
    const restored=tr.effects.findLast(effect=>effect.is(restore));
    if(restored)return restored.value;
    if(!tr.docChanged)return value;
    const old=tr.startState.doc;
    let seps=value.seps;
    tr.changes.iterChanges((fromA,toA,fromB,toB,inserted)=>{
      const removed=old.lineAt(toA).number-old.lineAt(fromA).number,added=inserted.lines-1;
      if(removed===added)return;
      const at=tr.newDoc.lineAt(fromB).number-1;
      const near=seps[at+removed]??seps[at-1]??value.eol;
      const next=Array.from({length:added},(_,i)=>i<removed?seps[at+i]:near);
      seps=[...seps.slice(0,at),...next,...seps.slice(at+removed)];
    });
    return seps===value.seps?value:{...value,seps};
  }
});
const preserve=invertedEffects.of(tr=>{
  const before=tr.startState.field(endings);
  return before===tr.state.field(endings)?[]:[restore.of(before)];
});
const style=HighlightStyle.define([
  {tag:tags.keyword,color:'var(--mira-syntax-keyword)'},
  {tag:[tags.string,tags.number],color:'var(--mira-syntax-literal)'},
  {tag:[tags.className,tags.function(tags.variableName),tags.definition(tags.variableName),
    tags.definition(tags.propertyName)],color:'var(--mira-syntax-name)'},
  {tag:tags.comment,color:'var(--mira-color-text-subtle)',fontStyle:'italic'}
]);
const extension=path=>/\.([cm]?[jt]s|[jt]sx)$/i.exec(path)?.[1].toLowerCase();
const language=path=>{
  const ext=extension(path);
  return ext?javascript({typescript:ext.includes('t'),jsx:ext.endsWith('x')||ext.endsWith('js')}):null;
};
const shapes={FunctionDeclaration:'VariableDefinition',ClassDeclaration:'VariableDefinition',
  MethodDeclaration:'PropertyDefinition',VariableDeclaration:'VariableDefinition',
  PropertyDeclaration:'PropertyDefinition',Property:'PropertyDefinition'};

export function createSeamBuffer(parent,onInput){
  let filePath='';
  const init=(text='')=>{
    const bom=text.startsWith('\uFEFF')?'\uFEFF':'';
    const parts=text.slice(bom.length).split(/(\r\n|\r|\n)/);
    const seps=parts.filter((_,i)=>i%2);
    return EditorState.create({doc:parts.filter((_,i)=>!(i%2)).join('\n'),extensions:[
      endings.init(()=>({bom,seps,eol:seps[0]??'\n',})),
      preserve,hit,lineNumbers(),highlightActiveLineGutter(),highlightActiveLine(),history(),
      bracketMatching(),language(filePath)??[],syntaxHighlighting(style),EditorView.lineWrapping,
      EditorView.contentAttributes.of({'aria-label':'Code'}),
      keymap.of([...defaultKeymap,...historyKeymap]),
      EditorView.updateListener.of(update=>{if(update.docChanged)onInput()})
    ]});
  };
  const view=new EditorView({parent,state:init()});
  return {
    get text(){
      const {bom,seps}=view.state.field(endings);
      let out=bom,i=0;
      for(const line of view.state.doc.iterLines()){out+=(i?seps[i-1]:'')+line;i++}
      return out;
    },
    load(path,text){
      filePath=path;
      view.setState(init(text));
    },
    get source(){return view.state.doc.toString()},
    matches(search){
      if(!search)return [];
      const query=new SearchQuery({search,literal:true,caseSensitive:false});
      return Array.from(query.getCursor(view.state),({from,to})=>({from,to}));
    },
    highlight(range,scroll=true){
      const effects=[mark.of(range?Decoration.set([Decoration.mark(
        {class:'cm-searchMatch cm-searchMatch-selected'}).range(range.from,range.to)]):Decoration.none)];
      if(range&&scroll)effects.push(EditorView.scrollIntoView(range.from,{y:'center'}));
      view.dispatch({effects});
    },
    symbols(){
      if(!extension(filePath))return [];
      const state=view.state;
      const doc=state.doc,tree=ensureSyntaxTree(state,doc.length,100)??syntaxTree(state);
      const rows=[],parents=[rows],enters=new Set();
      tree.iterate({enter(cursor){
        const node=cursor.node,child=Object.hasOwn(shapes,node.name)&&node.getChild(shapes[node.name]);
        if(!child)return;
        const named=node.name==='VariableDeclaration';
        const kind=node.name==='ClassDeclaration'?'class':
          named&&node.getChild('ObjectExpression')?'object':
          node.name==='MethodDeclaration'||node.name==='Property'&&node.getChild('ParamList')?'method':
          node.name==='FunctionDeclaration'||named&&(node.getChild('ArrowFunction')||
            node.getChild('FunctionExpression'))?'function':null;
        if(!kind||(kind==='method'&&parents.length===1))return;
        const suffix=kind==='function'||kind==='method'?'()':'';
        const row={kind,label:doc.sliceString(child.from,child.to)+suffix,
          from:child.from,to:child.to,line:doc.lineAt(child.from).number,children:[]};
        parents.at(-1).push(row);parents.push(row.children);enters.add(node.from+':'+node.name);
      },leave(node){if(enters.has(node.from+':'+node.name))parents.pop()}});
      return rows;
    },
    jump(from,to){
      view.dispatch({selection:{anchor:from,head:to},effects:EditorView.scrollIntoView(from,{y:'center'})});
      view.focus();
    },
    destroy(){view.destroy()}
  };
}
