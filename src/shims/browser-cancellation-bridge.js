/* Nonvisual binding of the frozen Stop action to its actual browser request. */
(() => {
  'use strict';
  if (Object.hasOwn(globalThis,'__miraBrowserCancellation')) throw Error('MIRA_CANCELLATION_BRIDGE_DUPLICATE');
  const key='local-ui-cancelled-turns-v1', requests=new Map(), capabilities=new WeakMap();
  const encoded=id=>typeof id==='string'?`s:${id}`:Number.isSafeInteger(id)?`n:${id}`:null;
  const nonce=()=>btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
  const read=()=>{try{const rows=JSON.parse(localStorage.getItem(key)||'[]');return Array.isArray(rows)?rows.slice(-64):[];}catch{return [];}};
  const write=rows=>localStorage.setItem(key,JSON.stringify(rows.slice(-64)));
  function store(row){write([...read().filter(old=>!(old.conversationId===row.conversationId&&(old.triggerUserId===row.triggerUserId||row.outputAssistantId!==null&&old.outputAssistantId===row.outputAssistantId))),row]);}
  function remember(snapshot){
    if(!snapshot)return;
    // A late abort listener may still hold the original submission snapshot.
    const owner = [...requests.values()].find(row => row.original?.snapshotId === snapshot.snapshotId &&
      row.browserId === snapshot.conversationId && row.steered);
    if (owner) snapshot = owner.snapshot;
    const user=snapshot.nodes.find(node=>node.id===snapshot.triggerUserId);
    if(user)store({conversationId:snapshot.conversationId,snapshotId:snapshot.snapshotId,triggerUserId:user.id,
      outputAssistantId:snapshot.outputAssistantId,userSha256:user.requestMessageSha256});
  }
  // Read the vendor's current placeholder identity, not its message content.
  // This also covers Stop while the vendor is still normalizing a new upload,
  // before its completion fetch (and therefore its AbortSignal) exists.
  function stopSource(conversationId){return new Promise(resolve=>{
    const open=indexedDB.open('LlamaUi');open.onerror=()=>resolve(null);
    open.onsuccess=()=>{
      const db=open.result;let tx,value=null;
      try{tx=db.transaction(['conversations','messages'],'readonly');}catch{db.close();resolve(null);return;}
      tx.onerror=tx.onabort=()=>{db.close();resolve(null)};
      tx.oncomplete=()=>{db.close();resolve(value)};
      const conversation=tx.objectStore('conversations').get(conversationId);
      conversation.onsuccess=()=>{
        if(!conversation.result)return;
        const output=tx.objectStore('messages').get(conversation.result.currNode);
        output.onsuccess=()=>{
          if(output.result?.role==='user'&&output.result.convId===conversationId){
            value={triggerUserId:encoded(output.result.id),outputAssistantId:null};return;
          }
          if(output.result?.role!=='assistant')return;
          const seen=new Set();const findUser=id=>{
            if(!id||seen.has(id)||seen.size>=8192)return;seen.add(id);
            const user=tx.objectStore('messages').get(id);
            user.onsuccess=()=>{const node=user.result;if(!node||node.convId!==conversationId)return;
              if(node.role==='user')value={triggerUserId:encoded(node.id),outputAssistantId:encoded(output.result.id)};
              else if(['assistant','tool'].includes(node.role))findUser(node.parent);};
          };findUser(output.result.parent);
        };
      };
    };
  });}
  const matches=(id,conversation)=>conversation&&(id===conversation||id.startsWith(conversation+'::'));
  const bridge=Object.freeze({
    begin(wireId,parent){
      if(requests.size>=64&&!requests.has(wireId)){
        const old=[...requests].find(([,row])=>row.finished);
        if(!old)throw Error('MIRA_BROWSER_REQUEST_CAPACITY');requests.delete(old[0]);
      }
      const controller=new AbortController(),signal=AbortSignal.any([controller.signal,...(parent?[parent]:[])]);
      const capability=Object.freeze({signal}),row={wireId,controller,signal,browserId:null,snapshot:null,finished:false};
      capabilities.set(capability,row);requests.delete(wireId);requests.set(wireId,row);return capability;
    },
    bind(capability,snapshot,resume=false){
      const row=capabilities.get(capability);if(!row)throw Error('MIRA_BROWSER_REQUEST_INVALID');
      row.browserId=snapshot.conversationId;row.snapshot=snapshot;row.original=snapshot;
      for(const [id,old] of requests)if(old!==row&&old.browserId===row.browserId)requests.delete(id);
      const pending=read().find(old=>old.conversationId===snapshot.conversationId&&
        (old.outputAssistantId===snapshot.outputAssistantId||old.outputAssistantId===null&&old.triggerUserId===snapshot.triggerUserId));
      if(row.signal.aborted||!resume&&pending?.userSha256===null){remember(snapshot);row.controller.abort(new DOMException('Stopped by user','AbortError'));}
      else if(pending)write(read().filter(old=>old.outputAssistantId!==snapshot.outputAssistantId));
    },
    steer(wireId, path, digest){
      const row=requests.get(wireId);
      if(!row || row.browserId!==path.conversationId || row.original?.triggerUserId!==path.triggerUserId)return;
      const id=path.steering.id;
      row.steered=true;
      row.snapshot={conversationId:path.conversationId,snapshotId:path.snapshotId,triggerUserId:id,
        outputAssistantId:path.outputAssistantId,nodes:[{id,requestMessageSha256:digest}]};
    },
    async stop(id,activeId){
      const owned=[...requests.values()].reverse().find(row=>row.wireId===id||matches(id,row.browserId));
      // A fresh native chat can emit Stop before the mounted UI publishes its
      // active ID. Verify the wire's conversation directly against vendor storage.
      const conversation=owned?.browserId||(matches(id,activeId)?activeId:typeof id==='string'?id.split('::')[0]:null);
      if(!conversation)return;
      const source=await stopSource(conversation);
      const current=[...requests.values()].reverse().find(row=>row.browserId===conversation&&
        (!source||row.snapshot?.triggerUserId===source.triggerUserId));
      if(current){remember({...current.snapshot,...(source?{outputAssistantId:source.outputAssistantId}:{})});current.controller.abort(new DOMException('Stopped by user','AbortError'));}
      else if(source)store({conversationId:conversation,snapshotId:nonce(),...source,userSha256:null});
    },
    rows(snapshot){
      if(!snapshot)return [];
      return read().filter(row=>row.conversationId===snapshot.conversationId&&row.triggerUserId!==snapshot.triggerUserId)
        .map(row=>({...row,outputAssistantId:row.outputAssistantId??snapshot.nodes.find(node=>node.role==='assistant'&&node.parentId===row.triggerUserId)?.id,
          userSha256:row.userSha256??snapshot.nodes.find(node=>node.id===row.triggerUserId)?.requestMessageSha256}))
        .filter(row=>typeof row.userSha256==='string'&&typeof row.outputAssistantId==='string');
    },
    // The tool adapter supplies its exact admitted wire identity on page exit.
    // Record synchronously: IndexedDB callbacks cannot be relied on at unload.
    abandon(wireId,outputAssistantId){
      const row=requests.get(wireId);if(!row?.snapshot)return;
      remember({...row.snapshot,...(outputAssistantId?{outputAssistantId}:{})});row.controller.abort(new DOMException('Page left during tool wait','AbortError'));
    },
    remember,
    forget(rows){const ids=new Set((rows||[]).map(row=>row.snapshotId));write(read().filter(row=>!ids.has(row.snapshotId)));},
    finish(capability){const row=capabilities.get(capability);if(row)row.finished=true;},
  });
  Object.defineProperty(globalThis,'__miraBrowserCancellation',{value:bridge});
})();
