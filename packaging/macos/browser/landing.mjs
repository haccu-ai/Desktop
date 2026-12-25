import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { openBrowserPipe } from "./browser-verification.mjs";

export function accountHome(address) {
  try {
    const url = new URL(address);
    return url.origin === "https://myaccount.google.com" && !url.username && !url.password &&
      /^\/(?:u\/[0-9]+\/?)?$/.test(url.pathname);
  } catch { return false; }
}

// Same condition as the accessibility observer: a completed top-level
// account landing, stable for four seconds. No form, script, credential,
// cookie or page content API. Only the final boolean goes to the guest.
export async function login(child) {
  const closed = once(child,"close");
  let session, loaded, main, stable, confirmed = false;
  const pipe = openBrowserPipe(child,event => {
    if (!session || event.sessionId !== session) return;
    const data = event.params;
    if (event.method === "Page.frameNavigated" && !data.frame.parentId) {
      main = data.frame.id;
      stable = loaded = undefined;
    }
    if (event.method === "Page.lifecycleEvent" && data.frameId === main && data.name === "load")
      loaded = data.loaderId;
  });
  try {
    let target;
    for (let n=0; n<80 && !target && pipe.alive(); n++) {
      target = (await pipe.call("Target.getTargets")).targetInfos.find(t => t.type === "page");
      if (!target) await wait(100);
    }
    if (!target) return false;
    session = (await pipe.call("Target.attachToTarget",{targetId:target.targetId,flatten:true})).sessionId;
    const page = (method,params) => pipe.call(method,params,session);
    await page("Page.enable");
    await page("Page.setLifecycleEventsEnabled",{enabled:true});
    await page("Page.navigate",{url:"https://accounts.google.com/"});
    while (pipe.alive()) {
      await wait(600);
      const {frame} = (await page("Page.getFrameTree")).frameTree;
      if (!loaded || frame.id !== main || frame.loaderId !== loaded || frame.unreachableUrl || !accountHome(frame.url)) {
        stable = undefined;
        continue;
      }
      stable ??= performance.now();
      if (performance.now() - stable >= 4000) {confirmed = true;break;}
    }
  } catch { confirmed = false; }
  finally {
    if (pipe.alive()) await pipe.call("Browser.close").catch(() => child.kill());
    pipe.close();
  }
  const [code] = await closed;
  return confirmed && code === 0;
}
