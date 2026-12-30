import { iconMarkup } from "./icons.js";

// Reader growth is temporary. Do not save it as the user's preferred size.
let growth, restored;
function releaseGrowth(){
  growth?.detach();
  growth=null;
}
// Edge can round either outer dimension up by one CSS pixel at fractional DPI.
const sameSize = (width, height, expected) =>
  Math.abs(width - expected.width) <= 1 && Math.abs(height - expected.before.height) <= 1;
const atExpandedPosition = (state,x,y) =>
  Number.isFinite(state.x) && Number.isFinite(state.y) && x === state.expandedX && y === state.expandedY;
export function preferredGeometry(actual) {
  if (!growth) {
    if (restored && sameSize(actual.width,actual.height,restored)) return {...actual,...restored.before};
    restored = null;
    return actual;
  }
  if (sameSize(actual.width,actual.height,growth)) {
    const position = atExpandedPosition(growth,actual.x,actual.y) ? {x:growth.x,y:growth.y} : {};
    return {...actual,...growth.before,...position};
  }
  if (actual.width !== growth.before.width || actual.height !== growth.before.height) releaseGrowth();
  return actual;
}

function expand(host, pending) {
  releaseGrowth();
  growth = pending;
  const position = () => {
    pending.expandedX = host.screenX;
    pending.expandedY = host.screenY;
  };
  position();
  const record = event => {
    if (growth !== pending || !sameSize(host.outerWidth,host.outerHeight,pending)) return;
    if(event)pending.detach();
    // A delayed resize event can arrive after a manual drag. Only a
    // horizontal screen-edge clamp may supersede the synchronous position.
    const left=host.screen.availLeft ?? 0;
    const clamped=Math.max(left,Math.min(pending.expandedX,left+host.screen.availWidth-pending.width));
    if (!event || (Math.abs(host.screenX-clamped)<=1 && Math.abs(host.screenY-pending.expandedY)<=1))
      position();
    pending.settled = true;
    if (pending.closing) resizeForReading(false,host);
    else if (pending.next !== undefined) {
      const next=pending.next;
      delete pending.next;
      setReadingExtra(next,host);
    }
  };
  // Immediate dimensions can precede Chromium's automatic position move.
  // Keep listening through intermediate sizes, then drop the listener.
  pending.detach=()=>host.removeEventListener?.("resize",record);
  try {
    host.addEventListener?.("resize",record);
    host.resizeTo(pending.width,pending.before.height);
    record();
  } catch { releaseGrowth(); }
}

const extraWidth = value => Number.isFinite(value) ? Math.max(0,Math.round(value)) : 0;

// Companions share the reader's original bounds. Never accumulate rounding
// across toggles or turn an automatic resize into the user's preference.
export function setReadingExtra(extra,host=window) {
  if (!growth) return;
  if (!growth.settled) { growth.next=extra; return; }
  if (!sameSize(host.outerWidth,host.outerHeight,growth)) { releaseGrowth(); return; }
  const width=Math.min(host.screen.availWidth,growth.baseWidth+extraWidth(extra));
  if (width===growth.width) return;
  const {before,baseWidth}=growth;
  const moved=!atExpandedPosition(growth,host.screenX,host.screenY);
  expand(host,{before,baseWidth,width,x:moved?host.screenX:growth.x,y:moved?host.screenY:growth.y});
}

export function resizeForReading(open, host = window, extra = 0) {
  if (open) {
    // A window manager may silently ignore resizeTo. An explicit reopen
    // at the original bounds is a fresh request, not a second growth step.
    if (growth?.closing && sameSize(host.outerWidth,host.outerHeight,
        {width:growth.before.width,before:growth.before})) {
      restored={width:growth.before.width,before:growth.before};
      releaseGrowth();
    }
    if (growth?.closing) {
      growth.closing=false;
      setReadingExtra(extra,host);
      return;
    }
    const available = host.screen.availWidth - host.outerWidth;
    if (available <= 0) return;
    const sidebar = parseFloat(host.getComputedStyle(host.document.documentElement).getPropertyValue("--mira-content-left")) || 0;
    // Size every cycle from the original logical bounds, not Edge’s rounded result.
    const before = preferredGeometry({width:host.outerWidth,height:host.outerHeight});
    restored = null;
    const baseWidth = before.width + Math.min(available,Math.max(0,Math.round(host.innerWidth-sidebar)));
    const width = Math.min(host.screen.availWidth,baseWidth+extraWidth(extra));
    expand(host,{before,baseWidth,width,x:host.screenX,y:host.screenY});
  } else if (growth) {
    if (!growth.settled && host.addEventListener) { growth.closing=true;return; }
    const {before,x,y} = growth;
    const returnToOrigin = atExpandedPosition(growth,host.screenX,host.screenY);
    const restore = sameSize(host.outerWidth,host.outerHeight,growth);
    releaseGrowth();
    if (restore) {
      try {
        host.resizeTo(before.width,before.height);
        restored = {before,width:before.width};
        if (returnToOrigin && (host.screenX !== x || host.screenY !== y))
          host.moveTo?.(x,y);
      } catch { /* Window manager owns final size. */ }
    }
  }
}

export function paintReaderToggle(toggle, open) {
  toggle.innerHTML = iconMarkup(open ? "collapseSidebar" : "expandSidebar", { size: "toolbar" });
  const label = open ? "Collapse this pane" : "Expand this pane";
  toggle.setAttribute("aria-expanded", String(open));
  toggle.setAttribute("aria-label", label);
  toggle.dataset.localUiFloatingItem = label;
  toggle.hidden = false;
}

export function layoutReader(state, open) {
  const peer=state.companion;
  const visible=Boolean(open && peer && !peer.element.hidden);
  if(peer){
    if(open && !peer.element.isConnected){
      peer.element.classList.add("mira-page--companion");
      peer.element.dataset.readerCompanion="";
      peer.toggle.dataset.readerCompanionToggle="";
      document.body.append(peer.element,peer.toggle);
      peer.refresh();
    }else if(!open){
      peer.suspend();
      peer.element.remove();
      peer.toggle.remove();
    }
  }
  document.body.classList.toggle("mira-reading-companion",visible);
  const width=visible?parseFloat(getComputedStyle(document.body).getPropertyValue("--mira-nav-default-width")):0;
  if(open!==state.open)resizeForReading(open,window,width);
  else if(open)setReadingExtra(width);
}
