import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { openBrowserPipe } from './browser-verification.mjs';

// Same page lifecycle, verification flow and result extraction on every host.
export async function serveSearchPipe({ child, captureExpression, presentBrowser, post }) {
  const closed = once(child,'close');
  const pipe = openBrowserPipe(child);
  try {
    let target;
    for (let i=0;i<80 && pipe.alive() && !target;i++) {
      target=(await pipe.call('Target.getTargets')).targetInfos.find(t=>t.type==='page');
      if (!target) await delay(100);
    }
    if (!target) throw Error('Search window unavailable');
    const {targetId}=target;
    const {sessionId}=await pipe.call('Target.attachToTarget',{targetId,flatten:true});
    const {windowId}=await pipe.call('Browser.getWindowForTarget',{targetId});
    const page=(method,params)=>pipe.call(method,params,sessionId);
    const windowState=state=>pipe.call('Browser.setWindowBounds',{windowId,bounds:{windowState:state}});
    await windowState('minimized');
    while (pipe.alive()) {
      const job=await post('/next').catch(()=>null);
      if (!job || job.retire) break;
      if (!job.id) continue;
      const {query,id,maxResults}=job;
      let shown=false;
      try {
        let previous=(await page('Page.getFrameTree')).frameTree.frame.loaderId;
        const address=new URL('https://www.google.com/search');
        address.searchParams.set('q',query);
        const navigation=await page('Page.navigate',{url:address.href});
        if (navigation.errorText) throw Error('Search navigation failed');
        const expression=`(${captureExpression})(${JSON.stringify(query)},${JSON.stringify(maxResults)})`;
        const deadline=Date.now()+15000;
        while (pipe.alive()) {
          await delay(450);
          await post('/alive',id);
          if (previous && previous===(await page('Page.getFrameTree')).frameTree.frame.loaderId) continue;
          previous=null;
          const result=(await page('Runtime.evaluate',{expression,returnByValue:true}))?.result?.value;
          if (result?.results) { await post('/result',id,result); break; }
          if (result?.challenge && !shown && (await post('/challenge',id)).show) {
            await windowState('normal');
            await page('Page.bringToFront');
            await presentBrowser(child);
            shown=true;
          } else if (!shown && !result?.challenge && Date.now()>deadline) {
            await post('/result',id,{unrecognized:true}); break;
          }
        }
        if (!pipe.alive()) throw Error('Search window closed');
      } catch { await post('/result',id,{closed:true}).catch(()=>{}); }
      finally { if (shown && pipe.alive()) await windowState('minimized'); }
    }
  } finally {
    if (pipe.alive()) await pipe.call('Browser.close').catch(()=>child.kill());
    pipe.close();
    await closed;
  }
}
