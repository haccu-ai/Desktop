import {codingSelection} from "./local/coding.mjs";
// One selection per job. Only staged inputs, never credentials or paths, reach preview.
import {discover,take} from "./local/discover.mjs";
const invalid=()=>{throw Object.assign(new Error("MIRA_CHAT_IMPORT_INPUT"),{code:"MIRA_CHAT_IMPORT_INPUT"});};
export function acquisition({registry,state,context}) {
  const remote=registry.adapters.find(a=>a.site);
  return {
    async site(id,{origin,email,password},request,onProgress) {
      const mine=state(id),{job,signal}=this.job(id,request);
      if(!remote||job.files.length) invalid();
      const ctx={job,origin,onProgress,fetchFn:context.fetchFn,resolvePublic:context.resolvePublic,
        signal:AbortSignal.any([signal,AbortSignal.timeout(3600000)])};
      if(email===undefined) {
        mine.origin=null;
        const result=await remote.site.probe(ctx);
        if(result.software) mine.origin=origin;
        mine.signIn=result.signIn===true;
        return result;
      }
      if(mine.origin!==origin||!mine.signIn) invalid();
      try {
        onProgress?.({preparing:true});
        const token=await remote.site.signIn(ctx,email,password);
        if(!token) return {reason:"signin.wrong"};
        mine.acquired=await remote.site.fetch(ctx,token);
        mine.previewId++;mine.held=null;
        return {ready:true};
      } catch {
        for(const file of [...job.files]) await job.removeInput(file);
        signal.throwIfAborted();return {reason:"reason.cantRead"};
      }
    },
    async local(id,{app,account,inspect,ids},request) {
      const mine=state(id),{job,signal}=this.job(id,request);
      if (app && registry.get(app)?.manifest.getExport?.transcript) {
        if (account !== undefined || job.files.length || mine.acquired) invalid();
        return codingSelection({app,inspect,ids,job,mine,signal,context,invalid});
      }
      if (ids !== undefined) invalid();
      if(job.files.length) {
        if(!mine.fileAccounts||app!==mine.fileAccounts.app||!mine.fileAccounts.accounts.some(a=>a.id===account)) invalid();
        mine.fileAccount=account;mine.held=null;mine.previewId++;
        return {ready:true,supplied:true};
      }
      if(!app) return {apps:await discover(registry,context)};
      const adapter=registry.get(app);
      if(!adapter?.local||inspect&&(!adapter.local.summary||account!==undefined)) invalid();
      if(inspect&&!(await discover(registry,context)).some(a=>a.id===app)) return {missing:true};
      if(account!==undefined && mine.copy && (mine.copy.app!==app||!mine.copy.accounts.some(a=>a.id===account))) invalid();
      try {
        if(account===undefined||!mine.copy) {
          mine.copy=null;
          mine.copy={app,...await take(adapter,context,job,signal)};
          if(account!==undefined&&!mine.copy.accounts.some(a=>a.id===account)) invalid();
          if(inspect) return {accounts:mine.copy.accounts,summary:adapter.local.summary(mine.copy.path)};
          if(account===undefined&&mine.copy.accounts.length>1) return {accounts:mine.copy.accounts};
        }
        mine.acquired=await adapter.local.load(mine.copy,account??mine.copy.accounts[0].id,job,signal);
        mine.previewId++;mine.held=null;
        return {ready:true};
      } catch(e) {
        mine.copy=null;
        for(const file of [...job.files]) await job.removeInput(file);
        signal.throwIfAborted();
        return {reason:["program.busy","reason.tooLarge"].includes(e.message)?e.message:"program.unreadable"};
      }
    },
  };
}
export function resources(mine,context,job) {
  if(mine.acquired&&mine.mapFile) return {...mine.acquired,inputs:[mine.acquired.inputs[0],mine.mapFile]};
  mine.fileAccounts=null;
  return mine.acquired??{codingTitles:mine.codingTitles,account:mine.fileAccount,requireAccount:(app,accounts)=>{mine.fileAccounts={app,accounts};},lookup:async(adapter,ids,signal)=>{
    try {
      const copy=await take(adapter,context,job,signal,{foldersOnly:true});
      return adapter.local.lookup(copy,ids);
    } catch {signal.throwIfAborted();return null;}
  }};
}
