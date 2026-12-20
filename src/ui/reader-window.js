// Reader growth is temporary. Do not save it as the user's preferred size.
let growth, restored;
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
  if (actual.width !== growth.before.width || actual.height !== growth.before.height) growth = null;
  return actual;
}

export function resizeForReading(open, host = window) {
  if (open) {
    const available = host.screen.availWidth - host.outerWidth;
    if (available <= 0) return;
    const sidebar = parseFloat(host.getComputedStyle(host.document.documentElement).getPropertyValue("--mira-content-left")) || 0;
    // Size every cycle from the original logical bounds, not Edge’s rounded result.
    const before = preferredGeometry({width:host.outerWidth,height:host.outerHeight});
    restored = null;
    const width = before.width + Math.min(available,Math.max(0,Math.round(host.innerWidth-sidebar)));
    growth = {before,width,x:host.screenX,y:host.screenY};
    const pending = growth;
    // Chromium reports the automatic move with the resize event. Never
    // mistake a subsequent drag to another position for that automatic move.
    const record = () => {
      if (growth !== pending || !sameSize(host.outerWidth,host.outerHeight,pending)) return;
      pending.expandedX = host.screenX;
      pending.expandedY = host.screenY;
    };
    try {
      host.addEventListener?.("resize",record,{once:true});
      host.resizeTo(width,before.height);
      record();
    } catch { growth=null; }
  } else if (growth) {
    const {before,x,y} = growth;
    const returnToOrigin = atExpandedPosition(growth,host.screenX,host.screenY);
    const restore = sameSize(host.outerWidth,host.outerHeight,growth);
    growth = null;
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
