// Same 16-row increment as chat (#620), but a reader starts at the beginning
// or at an explicitly linked passage. Never mount the entire prefix for a link.
// jump() re-windows around any passage, including one outside the mounted rows.
export function pageReader(scroll, passages, render, target, restore, signal) {
  const size = globalThis.__miraReader.size;
  let first = 0, end = 0, observer = null;

  // A distant jump discards its old window, including vendor mounts and annotation listeners.
  let lifetime;
  const row = passage => render(passage, lifetime.signal);
  function mount(index) {
    lifetime?.abort();
    lifetime = new AbortController();
    first = Math.max(0, index - Math.floor(size / 2));
    end = Math.min(passages.length, first + size);
    scroll.replaceChildren(...passages.slice(first,end).map(row));
  }

  function onIntersect(entries) {
    if (signal.aborted || !scroll.clientHeight) return;
    for (const {target:edge, isIntersecting} of entries) {
      if (!isIntersecting) continue;
      if (first && edge === scroll.firstElementChild) {
        const top = edge.getBoundingClientRect().top;
        const start = Math.max(0, first-size);
        scroll.prepend(...passages.slice(start,first).map(row));
        first = start;
        scroll.scrollTop += edge.getBoundingClientRect().top - top;
      } else if (end < passages.length && edge === scroll.lastElementChild) {
        const stop = Math.min(passages.length,end+size);
        scroll.append(...passages.slice(end,stop).map(row));
        end = stop;
      } else continue;
      observer.unobserve(edge);
      watch();
    }
  }

  function watch() {
    if (!first && end === passages.length) return;
    observer ??= new IntersectionObserver(onIntersect, {root:scroll, rootMargin:"300px 0px"});
    if (first) observer.observe(scroll.firstElementChild);
    if (end < passages.length) observer.observe(scroll.lastElementChild);
  }

  function jump(id) {
    const index = passages.findIndex(p => p.id === id);
    if (index < 0 || signal.aborted) return null;
    if (index < first || index >= end) {
      observer?.disconnect();
      mount(index);
      watch();
    }
    const node = scroll.children[index-first];
    node.scrollIntoView({block:"center"});
    return node;
  }

  const index = target ? passages.findIndex(p => p.id === target) : -1;
  mount(index);
  if (index >= 0) scroll.children[index-first].scrollIntoView({block:"center"});
  else scroll.scrollTop = restore;
  watch();
  signal.addEventListener("abort", () => {observer?.disconnect(); lifetime.abort();}, {once:true});
  return {jump};
}
