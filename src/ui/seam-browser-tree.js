const join = (parent, name) => parent ? `${parent}/${name}` : name;
function parse(reply) {
  if (!Array.isArray(reply?.entries) || typeof reply.truncated !== "boolean") throw TypeError("listing");
  const seen = new Set();
  const entries = reply.entries.map(({ name, kind }) => {
    if (typeof name !== "string" || /^\.{0,2}$|[/\\:\x00-\x1f]/.test(name) || seen.has(name) ||
        (kind !== "file" && kind !== "directory")) throw TypeError("entry");
    seen.add(name);
    return Object.freeze({ name, kind });
  });
  return { entries, truncated: reply.truncated };
}
export function createBrowserTree({ list, onChange = () => {} }) {
  const nodes = new Map(); // A node's identity is also its read token.
  let buffer = null, disposed = false;
  function listed(path) {
    if (!path) return path === "";
    const parent = path.slice(0, Math.max(0, path.lastIndexOf("/")));
    return nodes.get(parent)?.entries?.some(e => e.kind === "directory" && join(parent, e.name) === path);
  }
  async function load(path, node) {
    let next;
    try {
      const reply = await list(path);
      next = reply === null ? null : { status: "ready", ...parse(reply) };
    } catch { next = { status: "error" }; }
    if (nodes.get(path) !== node) return false;
    if (next) Object.assign(node, next);
    else nodes.delete(path);
    onChange();
    return node.status === "ready";
  }
  async function expand(path = "") {
    if (disposed || !listed(path)) return false;
    const current = nodes.get(path);
    if (current && current.status !== "error") return current.pending;
    const node = { status: "loading" };
    nodes.set(path, node);
    node.pending = load(path, node);
    onChange();
    return node.pending;
  }
  function collapse(path = "") {
    let removed = false;
    for (const key of nodes.keys())
      if (!path || key === path || key.startsWith(`${path}/`)) removed = nodes.delete(key) || removed;
    if (removed) onChange();
  }
  function rows(path = "", depth = 0) {
    return (nodes.get(path)?.entries ?? []).flatMap(({ name, kind }) => {
      const child = join(path, name), status = nodes.get(child)?.status ?? null;
      return [{ path: child, name, kind, depth, expanded: status !== null, status },
        ...rows(child, depth + 1)];
    });
  }
  return Object.freeze({ expand, collapse, rows,
    state(path = "") {
      const node = nodes.get(path);
      return node ? { status: node.status, truncated: node.truncated ?? false } : null;
    },
    setSymbols(path, text, items) { if (!disposed) buffer = { path, text, items }; },
    symbols: (path, text) => buffer?.path === path && buffer.text === text ? buffer.items : [],
    reset() { buffer = null; collapse(); },
    dispose() { disposed = true; buffer = null; nodes.clear(); } });
}
