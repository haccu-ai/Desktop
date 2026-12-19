import { extname, isAbsolute } from "node:path";

const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const escapeXml = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const safeColour = (value, fallback = "#6757e8") => (/^(#[0-9a-f]{3,8}|[a-z]{3,20})$/i.test(String(value || "")) ? String(value) : fallback);
const wrapText = (text, width = 88) => {
  const lines = [];
  for (const paragraph of String(text).split(/\r?\n/)) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    let line = "";
    for (const word of words) {
      if (line && `${line} ${word}`.length > width) { lines.push(line); line = word; }
      else line = line ? `${line} ${word}` : word;
    }
    lines.push(line);
  }
  return lines;
};
const svgText = (label, x, y, width = 24) => {
  const lines = wrapText(label, width).filter(Boolean);
  const start = y - ((lines.length - 1) * 8);
  return `<text x="${x}" y="${start}" text-anchor="middle" dominant-baseline="middle" font-family="Arial, sans-serif" font-size="14" fill="#20243a">${lines.map((line, index) => `<tspan x="${x}" dy="${index ? 16 : 0}">${escapeXml(line)}</tspan>`).join("")}</text>`;
};
const safePath = (value) => {
  if (typeof value !== "string" || !value || isAbsolute(value) || value.includes("\0") || value.split(/[\\/]/).some((part) => !part || part === "." || part === "..")) fail("DOCUMENT_INPUT_INVALID");
  return value;
};

// Retained Mermaid/dagre SVG generation: pure string construction only.
export function createDiagramService({ deps } = {}) {
  if (!deps) fail("DOCUMENT_DIAGRAM_SERVICE_INVALID");
  const dagre = deps.requirePublic("@dagrejs/dagre");
  function flowchartSvg(nodes, edges, direction) {
    const graph = new dagre.graphlib.Graph({ multigraph: true });
    graph.setGraph({ rankdir: direction, nodesep: 48, ranksep: 70, marginx: 30, marginy: 30 });
    graph.setDefaultEdgeLabel(() => ({}));
    for (const node of nodes) graph.setNode(node.id, { width: Math.max(150, Math.min(260, String(node.label).length * 8 + 40)), height: node.type === "decision" ? 110 : 70, node });
    edges.forEach((edge, index) => graph.setEdge(edge.from, edge.to, { edge, width: Math.max(0, String(edge.label).length * 7), height: edge.label ? 20 : 0 }, `edge-${index}`));
    dagre.layout(graph);
    const info = graph.graph();
    const edgeSvg = graph.edges().map((key) => {
      const value = graph.edge(key);
      const points = value.points.map((point) => `${point.x},${point.y}`).join(" ");
      const label = value.edge.label ? `<text x="${value.x}" y="${value.y - 5}" text-anchor="middle" font-family="Arial, sans-serif" font-size="12" fill="#52566c">${escapeXml(value.edge.label)}</text>` : "";
      return `<polyline points="${points}" fill="none" stroke="#6b7086" stroke-width="2" marker-end="url(#arrow)"/>${label}`;
    }).join("");
    const nodeSvg = nodes.map((node) => {
      const layout = graph.node(node.id);
      const fill = safeColour(node.colour, node.type === "decision" ? "#fff3cf" : node.type === "start" || node.type === "end" ? "#dff5e8" : "#eef0ff");
      let shape;
      if (node.type === "decision") shape = `<polygon points="${layout.x},${layout.y - layout.height / 2} ${layout.x + layout.width / 2},${layout.y} ${layout.x},${layout.y + layout.height / 2} ${layout.x - layout.width / 2},${layout.y}" fill="${fill}" stroke="#454b69" stroke-width="2"/>`;
      else shape = `<rect x="${layout.x - layout.width / 2}" y="${layout.y - layout.height / 2}" width="${layout.width}" height="${layout.height}" rx="${node.type === "start" || node.type === "end" ? 34 : 9}" fill="${fill}" stroke="#454b69" stroke-width="2"/>`;
      return `${shape}${svgText(node.label, layout.x, layout.y, Math.max(14, Math.floor(layout.width / 8)))}`;
    }).join("");
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${Math.ceil(info.width)} ${Math.ceil(info.height)}" width="${Math.ceil(info.width)}" height="${Math.ceil(info.height)}"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#6b7086"/></marker></defs><rect width="100%" height="100%" fill="#ffffff"/>${edgeSvg}${nodeSvg}</svg>`;
  }
  function mermaidFlowchart(nodes, edges, direction) {
    const ids = new Map(nodes.map((node, index) => [node.id, `N${index + 1}`]));
    const definitions = nodes.map((node) => {
      const id = ids.get(node.id);
      const label = String(node.label).replace(/"/g, "&quot;");
      if (node.type === "decision") return `  ${id}{"${label}"}`;
      if (node.type === "start" || node.type === "end") return `  ${id}(["${label}"])`;
      return `  ${id}["${label}"]`;
    });
    const links = edges.map((edge) => `  ${ids.get(edge.from)} ${edge.label ? `-->|"${String(edge.label).replace(/"/g, "&quot;")}"|` : "-->"} ${ids.get(edge.to)}`);
    return `flowchart ${direction}\n${[...definitions, ...links].join("\n")}\n`;
  }
  async function createFlowchart(ctx, lease, { svgPath, mermaidPath, direction, nodes, edges }, signal) {
    // Handler defaults are materialized only after successful admission.
    const directionValue = ["TB", "LR", "BT", "RL"].includes(direction) ? direction : "TB";
    const nodeValues = Array.isArray(nodes) ? nodes : [];
    const edgeValues = Array.isArray(edges) ? edges : [];
    safePath(svgPath); safePath(mermaidPath);
    if (![".svg"].includes(extname(svgPath).toLowerCase()) || ![".mmd", ".mermaid", ".md"].includes(extname(mermaidPath).toLowerCase())) fail("DOCUMENT_INPUT_INVALID");
    if (!nodeValues.length || nodeValues.length > 150 || edgeValues.length > 300) fail("DOCUMENT_INPUT_INVALID");
    for (const node of nodeValues) {
      if (typeof node?.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(node.id) || typeof node?.label !== "string" || !node.label || node.label.length > 300 ||
          !["start", "process", "decision", "end"].includes(node?.type ?? "process")) fail("DOCUMENT_INPUT_INVALID");
    }
    const ids = new Set(nodeValues.map((node) => node.id));
    if (ids.size !== nodeValues.length) fail("DOCUMENT_INPUT_INVALID");
    for (const edge of edgeValues) {
      const label = edge?.label ?? "";
      if (typeof edge?.from !== "string" || !edge.from || typeof edge?.to !== "string" || !edge.to || !ids.has(edge.from) || !ids.has(edge.to) || typeof label !== "string" || label.length > 120) fail("DOCUMENT_INPUT_INVALID");
    }
    const svg = flowchartSvg(nodeValues, edgeValues, directionValue);
    const mermaid = mermaidFlowchart(nodeValues, edgeValues, directionValue);
    const first = await ctx.writeOutput(lease, svgPath, Buffer.from(svg, "utf8"), "image/svg+xml", signal);
    const second = await ctx.writeOutput(lease, mermaidPath, Buffer.from(mermaid, "utf8"), "text/plain", signal);
    return { text: `Created flowchart ${svgPath} and ${mermaidPath}`, extraction: null, outputs: [first, second] };
  }
  async function createSvgDiagram(ctx, lease, { path, width, height, boxes, connectors }, signal) {
    // Handler defaults are materialized only after successful admission.
    const widthValue = Number.isInteger(width) ? width : 1200;
    const heightValue = Number.isInteger(height) ? height : 800;
    const boxValues = Array.isArray(boxes) ? boxes : [];
    const connectorValues = Array.isArray(connectors) ? connectors : [];
    safePath(path);
    if (extname(path).toLowerCase() !== ".svg" || widthValue < 200 || widthValue > 4000 || heightValue < 200 || heightValue > 4000) fail("DOCUMENT_INPUT_INVALID");
    if (!boxValues.length || boxValues.length > 200 || connectorValues.length > 400) fail("DOCUMENT_INPUT_INVALID");
    for (const box of boxValues) {
      if (typeof box?.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(box.id) || typeof box?.label !== "string" || box.label.length > 500 ||
          typeof box?.x !== "number" || box.x < 0 || box.x > 4000 || typeof box?.y !== "number" || box.y < 0 || box.y > 4000 ||
          typeof box?.width !== "number" || box.width < 40 || box.width > 2000 || typeof box?.height !== "number" || box.height < 30 || box.height > 2000 ||
          !["rectangle", "rounded", "ellipse"].includes(box?.shape ?? "rounded")) fail("DOCUMENT_INPUT_INVALID");
    }
    const byId = new Map(boxValues.map((box) => [box.id, box]));
    if (byId.size !== boxValues.length) fail("DOCUMENT_INPUT_INVALID");
    const connectorSvg = connectorValues.map((connector) => {
      const from = byId.get(connector?.from);
      const to = byId.get(connector?.to);
      const label = connector?.label ?? "";
      if (!from || !to || typeof label !== "string" || label.length > 120) fail("DOCUMENT_INPUT_INVALID");
      const x1 = from.x + from.width / 2; const y1 = from.y + from.height / 2;
      const x2 = to.x + to.width / 2; const y2 = to.y + to.height / 2;
      const labelSvg = label ? `<text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 6}" text-anchor="middle" font-family="Arial, sans-serif" font-size="12" fill="#52566c">${escapeXml(label)}</text>` : "";
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#6b7086" stroke-width="2" marker-end="url(#arrow)"/>${labelSvg}`;
    }).join("");
    const boxSvg = boxValues.map((box) => {
      const fill = safeColour(box.colour, "#eef0ff");
      const shape = box.shape === "ellipse"
        ? `<ellipse cx="${box.x + box.width / 2}" cy="${box.y + box.height / 2}" rx="${box.width / 2}" ry="${box.height / 2}" fill="${fill}" stroke="#454b69" stroke-width="2"/>`
        : `<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="${box.shape === "rounded" ? 12 : 0}" fill="${fill}" stroke="#454b69" stroke-width="2"/>`;
      return `${shape}${svgText(box.label, box.x + box.width / 2, box.y + box.height / 2, Math.max(10, Math.floor(box.width / 8)))}`;
    }).join("");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${widthValue} ${heightValue}" width="${widthValue}" height="${heightValue}"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#6b7086"/></marker></defs><rect width="100%" height="100%" fill="#fff"/>${connectorSvg}${boxSvg}</svg>`;
    const output = await ctx.writeOutput(lease, path, Buffer.from(svg, "utf8"), "image/svg+xml", signal);
    return { text: `Created ${path}`, extraction: null, outputs: [output] };
  }
  return Object.freeze({ createFlowchart, createSvgDiagram, flowchartSvg, mermaidFlowchart });
}
