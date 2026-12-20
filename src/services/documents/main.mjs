#!/usr/bin/env node
import { constants } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createDocumentDependencies } from "../../plugins/projects-rag/documents/dependencies.mjs";
import { createReplayClaims } from "../../plugins/projects-rag/documents/replay-claims.mjs";
import { encodeDocumentEnvelope } from "../../plugins/projects-rag/documents/result-envelope.mjs";
import { publicDocumentToolName } from "../../plugins/projects-rag/documents/operation-permit.mjs";
import { expectedDocumentOutputs } from "../../plugins/projects-rag/document-service.mjs";
import { createDocumentScopeService } from "./scope.mjs";
import { createOfficeController } from "./office-controller.mjs";
import { createExtractionService } from "./extraction.mjs";
import { createGenerationService } from "./generation.mjs";
import { createDiagramService } from "./diagrams.mjs";
import { readInput, readInputText, writeOutput } from "./rooted-io.mjs";
import { createOcrWorker } from "./ocr-worker.mjs";

export { createOcrWorker };

const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const RESERVED = "__mira_operation_scope";
const ZERO_ID = "0".repeat(32);
const FAILURE_TEXT = Object.freeze({
  DOCUMENT_SCOPE_DENIED: "Document access was denied.",
  DOCUMENT_SCOPE_EXPIRED: "The document operation expired.",
  DOCUMENT_INPUT_INVALID: "The document input is invalid.",
  DOCUMENT_UNSUPPORTED_FORMAT: "This document format is unsupported.",
  DOCUMENT_LIMIT_EXCEEDED: "The document exceeds an operation limit.",
  DOCUMENT_OPERATION_FAILED: "The document operation failed.",
  DOCUMENT_CLEANUP_DEBT: "Document cleanup could not be confirmed.",
});
const errorCodeFor = (error) => {
  const code = error?.code;
  if (code === "DOCUMENT_SCOPE_DENIED" || code === "DOCUMENT_SCOPE_BINDING_MISMATCH" || code === "DOCUMENT_SCOPE_RETIRED" || code === "DOCUMENT_SCOPE_INVALID" || code === "DOCUMENT_SCOPE_ROOT_INVALID" || code === "DOCUMENT_SCOPE_SIGNATURE_INVALID" || code === "DOCUMENT_SCOPE_EPOCH_MISMATCH") return "DOCUMENT_SCOPE_DENIED";
  if (code === "DOCUMENT_SCOPE_EXPIRED" || code === "DOCUMENT_OPERATION_EXPIRED") return "DOCUMENT_SCOPE_EXPIRED";
  if (code === "DOCUMENT_INPUT_MANIFEST_INVALID" || code === "DOCUMENT_INPUT_INVALID" || code === "DOCUMENT_EXTRACTION_INVALID") return "DOCUMENT_INPUT_INVALID";
  if (code === "DOCUMENT_UNSUPPORTED_FORMAT") return "DOCUMENT_UNSUPPORTED_FORMAT";
  if (code === "DOCUMENT_LIMIT_EXCEEDED" || code === "DOCUMENT_PDF_INFO_INVALID" || code === "DOCUMENT_PDF_PAGE_INVALID") return "DOCUMENT_LIMIT_EXCEEDED";
  return "DOCUMENT_OPERATION_FAILED";
};
// The signed payload is publicly base64-decodable; only the HMAC needs the secret.
const permitIds = (permit) => {
  try {
    const payload = JSON.parse(Buffer.from(String(permit).split(".")[0] ?? "", "base64url").toString("utf8"));
    if (typeof payload?.operationId === "string" && /^[0-9a-f]{32}$/.test(payload.operationId) && typeof payload.invocationId === "string" && /^[0-9a-f]{32}$/.test(payload.invocationId)) return { operationId: payload.operationId, invocationId: payload.invocationId };
  } catch {}
  return { operationId: ZERO_ID, invocationId: ZERO_ID };
};

// The one narrow production root-acquisition seam, shared by main() and the
// contract test: no-follow, directory only, so a symlink or non-directory
// MIRA_DOCUMENT_ROOT is rejected before any owner is constructed.
export const openServiceRoot = (path) => open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);

// The production root-lifetime seam and sole root closer: dependent owners
// that may use replay/scope/root-derived descriptors settle first; only
// after that dependent join settles is the retained root descriptor closed.
// The entire join is cached so repeated EOF/signal/transport/bootstrap
// callers share one completion and the root close occurs exactly once.
export function createRootLifetime({ rootHandle } = {}) {
  if (!rootHandle || !Number.isSafeInteger(rootHandle.fd)) fail("DOCUMENT_SERVICE_ROOT_LIFETIME_INVALID");
  const dependents = [];
  let joinPromise = null;
  return Object.freeze({
    add(owner) {
      if (!owner || (typeof owner.dispose !== "function" && typeof owner.close !== "function")) fail("DOCUMENT_SERVICE_ROOT_LIFETIME_INVALID");
      if (joinPromise) fail("DOCUMENT_SERVICE_ROOT_LIFETIME_INVALID");
      dependents.push(owner);
    },
    join() {
      joinPromise ??= (async () => {
        const results = await Promise.allSettled(dependents.map((owner) => (owner.dispose ? owner.dispose() : owner.close())));
        const failures = results.filter((result) => result.status === "rejected").map((result) => result.reason);
        try { await rootHandle.close(); }
        catch (error) { failures.push(error); }
        return failures;
      })();
      return joinPromise;
    },
  });
}

// Production bootstrap aggregation: the original bootstrap error stays
// primary; dependent/root cleanup failures are retained alongside it.  A
// clean cleanup rethrows the bootstrap error unchanged.
export async function settleBootstrapFailure(bootstrapError, join) {
  const failures = await join;
  if (!failures.length) return bootstrapError;
  const aggregate = new Error("DOCUMENT_SERVICE_BOOTSTRAP_FAILED");
  aggregate.code = "DOCUMENT_SERVICE_BOOTSTRAP_FAILED";
  aggregate.cause = [bootstrapError, ...failures];
  return aggregate;
}

export function createServiceContext({ deps, generation, diagrams, extraction } = {}) {
  if (!deps || !generation || !diagrams || !extraction) fail("DOCUMENT_SERVICE_INVALID");
  const ctx = Object.freeze({ readInput, writeOutput, readInputText });
  const run = {
    // Metadata-only: never opens the reserved-but-absent input paths.  The
    // scoped listing is truncated at the selected 1000-item bound and the
    // truncation is reported explicitly, never silently dropped.
    list: async (ctx, lease, input, signal) => {
      const names = lease.manifest.inputs.map((entry) => entry.viewName).sort();
      if (!names.length) return { text: "No documents found.", extraction: null, outputs: [] };
      const truncated = names.length > 1000;
      const shown = truncated ? names.slice(0, 1000) : names;
      return { text: shown.join("\n") + (truncated ? `\n(Truncated: showing first 1000 of ${names.length} documents.)` : ""), extraction: null, outputs: [] };
    },
    read: async (ctx, lease, input, signal) => {
      const bytes = await ctx.readInput(lease, input.path, signal);
      const result = await extraction.extract(bytes, input.path, { signal });
      return { text: result.text, extraction: result, outputs: [] };
    },
    ocr: async (ctx, lease, input, signal) => {
      const bytes = await ctx.readInput(lease, input.path, signal);
      const result = await extraction.extract(bytes, input.path, { forceOcr: true, maximumPdfPages: input.maximumPdfPages ?? 20, maximumImagePages: input.maximumImagePages ?? 20, signal });
      return { text: result.text || "No text was detected.", extraction: result, outputs: [] };
    },
  };
  return Object.freeze({ ctx, run,
    dispatch(name, ctx, lease, input, signal) {
      switch (name) {
        case "documents_list_documents": return run.list(ctx, lease, input, signal);
        case "documents_read_document": return run.read(ctx, lease, input, signal);
        case "documents_ocr_document": return run.ocr(ctx, lease, input, signal);
        case "documents_write_document": return generation.writeText(ctx, lease, input.path, input.content, signal);
        case "documents_replace_in_document": return generation.replaceText(ctx, lease, input, signal);
        case "documents_create_word_document": return generation.createWord(ctx, lease, input, signal);
        case "documents_create_spreadsheet": return generation.createSpreadsheet(ctx, lease, input, signal);
        case "documents_create_presentation": return generation.createPresentation(ctx, lease, input, signal);
        case "documents_create_pdf": return generation.createPdf(ctx, lease, input, signal);
        case "documents_create_flowchart": return diagrams.createFlowchart(ctx, lease, input, signal);
        case "documents_create_svg_diagram": return diagrams.createSvgDiagram(ctx, lease, input, signal);
        default: fail("DOCUMENT_SCOPE_INVALID");
      }
    },
  });
}

// One admitted tool call: verify the permit against the service scope, run the
// tool inside the opaque operation root, then emit the closed envelope.  The
// expected output list is derived from the validated tool arguments before
// dispatch (the selected format table), never from returned output claims.
// Replay admission is the scope's one owned seam; the router performs no
// second claim.
export function createToolRouter({ scope, service }) {
  if (!scope || !service) fail("DOCUMENT_SERVICE_INVALID");
  return Object.freeze({
    async call(toolName, arguments_) {
      const args = arguments_ && typeof arguments_ === "object" ? { ...arguments_ } : {};
      const permit = args[RESERVED];
      delete args[RESERVED];
      const ids = permitIds(permit);
      const expectedOutputs = () => expectedDocumentOutputs(toolName, args);
      const envelope = (value, ok, errorCode) => {
        const outputs = ok ? value.outputs : [];
        const body = { v: 1, operationId: ids.operationId, invocationId: ids.invocationId, toolName, ok, text: value.text, extraction: value.extraction, outputs, errorCode };
        const expected = ok ? expectedOutputs() : [];
        return encodeDocumentEnvelope(body, { operationId: ids.operationId, invocationId: ids.invocationId, toolName, outputs: expected });
      };
      let lease;
      try {
        lease = await scope.admit({ permit, toolName, ordinaryArguments: args });
      } catch (error) {
        const code = errorCodeFor(error);
        return { content: [{ type: "text", text: envelope({ text: FAILURE_TEXT[code], extraction: null }, false, code) }], isError: true };
      }
      // The handler receives the admitted scope's one composed deadline /
      // retirement signal, never a fresh never-aborted signal.  The dispatch
      // work is tracked before it is awaited.
      let value; let dispatchError;
      const dispatchWork = (async () => {
        try { value = await service.dispatch(toolName, service.ctx, lease, args, lease.signal); }
        catch (error) { dispatchError = error; }
      })();
      lease.trackWork(dispatchWork);
      await dispatchWork;
      // Settlement is attempted exactly once; the stored promise is shared by
      // any concurrent caller.  A cleanup failure escapes as a
      // service/transport failure — never an ordinary settled envelope.
      try { await lease.settle(); } catch (debt) { throw debt; }
      if (dispatchError) {
        const code = errorCodeFor(dispatchError);
        return { content: [{ type: "text", text: envelope({ text: FAILURE_TEXT[code], extraction: null }, false, code) }], isError: true };
      }
      // Success: the exact nine-field envelope validated against the
      // independently derived expected output list.
      const result = { content: [{ type: "text", text: envelope(value, true, null) }], isError: false };
      return result;
    },
  });
}

const TOOL_BARE_NAMES = Object.freeze(["list_documents", "read_document", "ocr_document", "write_document",
  "replace_in_document", "create_word_document", "create_spreadsheet", "create_presentation",
  "create_pdf", "create_flowchart", "create_svg_diagram"]);

export const DOCUMENT_TOOL_SCHEMAS = Object.freeze({
  documents_list_documents: {},
  documents_read_document: { path: "path" },
  documents_ocr_document: { path: "path", maximumPdfPages: "pages", maximumImagePages: "pages" },
  documents_write_document: { path: "path", content: "content" },
  documents_replace_in_document: { path: "path", oldText: "old", newText: "new", replaceAll: "bool" },
  documents_create_word_document: { path: "docx", title: "title", paragraphs: "strings", tables: "tables" },
  documents_create_spreadsheet: { path: "xlsx", sheets: "sheets" },
  documents_create_presentation: { path: "pptx", title: "title", slides: "slides" },
  documents_create_pdf: { path: "pdf", title: "title", paragraphs: "strings" },
  documents_create_flowchart: { svgPath: "svg", mermaidPath: "mermaid", direction: "direction", nodes: "nodes", edges: "edges" },
  documents_create_svg_diagram: { path: "svg", width: "size", height: "size", boxes: "boxes", connectors: "edges" },
});

const zodField = (z, kind) => {
  // Base fields are optional; require inputs below without changing the signed
  // ordinary arguments before scope verification.  Handler defaults are
  // materialized only after successful admission.
  switch (kind) {
    case "path": return z.string().min(1).optional();
    case "pages": return z.number().int().min(1).max(50).optional();
    case "content": return z.string().max(10 * 1024 * 1024).optional();
    case "old": return z.string().min(1).optional();
    case "new": return z.string().optional();
    case "bool": return z.boolean().optional();
    case "docx": return z.string().regex(/\.docx$/i).optional();
    case "xlsx": return z.string().regex(/\.xlsx$/i).optional();
    case "pptx": return z.string().regex(/\.pptx$/i).optional();
    case "pdf": return z.string().regex(/\.pdf$/i).optional();
    case "svg": return z.string().regex(/\.svg$/i).optional();
    case "mermaid": return z.string().regex(/\.(mmd|mermaid|md)$/i).optional();
    case "direction": return z.enum(["TB", "LR", "BT", "RL"]).optional();
    case "strings": return z.array(z.string()).optional();
    case "title": return z.string().optional();
    case "size": return z.number().int().min(200).max(4000).optional();
    case "tables": return z.array(z.strictObject({ headers: z.array(z.string()).optional(), rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))).optional() })).optional();
    case "sheets": return z.array(z.strictObject({ name: z.string().min(1).max(31), rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))).optional(), headerRow: z.boolean().optional() })).min(1).optional();
    case "slides": return z.array(z.strictObject({ title: z.string().optional(), body: z.string().optional(), bullets: z.array(z.string()).optional() })).min(1).optional();
    case "nodes": return z.array(z.strictObject({ id: z.string().regex(/^[A-Za-z0-9_-]+$/), label: z.string().min(1).max(300), type: z.enum(["start", "process", "decision", "end"]).optional(), colour: z.string().optional() })).min(1).max(150).optional();
    case "edges": return z.array(z.strictObject({ from: z.string().min(1), to: z.string().min(1), label: z.string().max(120).optional() })).max(300).optional();
    case "boxes": return z.array(z.strictObject({ id: z.string().regex(/^[A-Za-z0-9_-]+$/), label: z.string().max(500), x: z.number().min(0).max(4000), y: z.number().min(0).max(4000), width: z.number().min(40).max(2000), height: z.number().min(30).max(2000), shape: z.enum(["rectangle", "rounded", "ellipse"]).optional(), colour: z.string().optional() })).min(1).max(200).optional();
    default: fail("DOCUMENT_SERVICE_INVALID");
  }
};

export function documentInputSchema(z, name) {
  const fields = {};
  for (const [key, kind] of Object.entries(DOCUMENT_TOOL_SCHEMAS[name])) fields[key] = zodField(z, kind);
  if (name === "documents_write_document" || name === "documents_replace_in_document") {
    for (const key of name === "documents_write_document" ? ["path", "content"] : ["path", "oldText", "newText"]) {
      fields[key] = fields[key].unwrap();
    }
  }
  if (name === "documents_create_flowchart") {
    fields.svgPath = fields.svgPath.unwrap().describe("Output filename, e.g. chart.svg. Not SVG drawing commands.");
    fields.mermaidPath = fields.mermaidPath.unwrap().describe("Second output filename, e.g. chart.mmd. Not diagram text.");
    fields.nodes = fields.nodes.unwrap().describe("Flowchart boxes with unique ids and labels.");
    fields.edges = fields.edges.describe("Connections between node ids.");
  }
  fields[RESERVED] = z.string().optional();
  return z.strictObject(fields);
}

export async function main() {
  const env = process.env;
  const payloadRoot = env.MIRA_DOCUMENT_PAYLOAD_ROOT, artifactId = env.MIRA_DOCUMENT_ARTIFACT_ID, manifestPath = env.MIRA_DOCUMENT_MANIFEST_PATH;
  const root = env.MIRA_DOCUMENT_ROOT, launcherEpoch = env.MIRA_DOCUMENT_LAUNCH_EPOCH, secret = env.MIRA_DOCUMENT_SCOPE_SECRET;
  if (!payloadRoot || !artifactId || !manifestPath || !root || !launcherEpoch || !secret) fail("DOCUMENT_SERVICE_ENV_INVALID");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (manifest.artifactId !== artifactId || typeof manifest.component !== "string" || !manifest.component) fail("DOCUMENT_SERVICE_ENV_INVALID");
  const verifiedDocuments = Object.freeze({ component: manifest.component, root: payloadRoot, artifactId, manifest: Object.freeze(manifest) });
  const deps = createDocumentDependencies(verifiedDocuments);
  // One guarded ownership scope from the first root/epoch acquisition: the
  // production root-lifetime join settles every dependent owner first, then
  // closes the retained root descriptor exactly once.  One cached join
  // promise is shared by shutdown, EOF, transport closure and bootstrap
  // failure.
  let lifetime = null;
  try {
    // The one narrow production root-acquisition seam: no-follow, directory
    // only; a symlink/non-directory root is a bootstrap failure before any
    // owner is constructed.  The exact descriptor is retained and never
    // path-reopened for replay or scope authority.
    let rootHandle;
    try {
      rootHandle = await openServiceRoot(root);
    } catch (error) {
      // R27 F15 — every root-acquisition failure is the one bounded bootstrap
      // code at the CLI boundary; the original kernel cause stays internal and
      // no descriptor was acquired.
      const bounded = new Error("DOCUMENT_SCOPE_ROOT_INVALID");
      bounded.code = "DOCUMENT_SCOPE_ROOT_INVALID";
      bounded.cause = error;
      throw bounded;
    }
    lifetime = createRootLifetime({ rootHandle });
    // Exactly one replay-claims owner from the retained descriptor +
    // launcher epoch; production omits maximumActive (fixed 8192).  Replay
    // and scope both borrow the retained root descriptor; only the
    // root-lifetime seam closes it.
    const replay = createReplayClaims({ rootHandle, launcherEpoch });
    const scope = await createDocumentScopeService({ root, launcherEpoch, secret: Buffer.from(secret, "hex"), rootHandle, replay });
    lifetime.add({ dispose: scope.dispose });
    const office = createOfficeController({ workerUrl: new URL("./office-worker.mjs", import.meta.url), workerData: { unzipperPath: deps.resolvePublic("unzipper"), jszipPath: deps.resolvePublic("jszip"), exceljsPath: deps.resolvePublic("exceljs"), cheerioPath: deps.resolvePublic("cheerio") } });
    lifetime.add({ dispose: () => { office.beginRetire(); return office.quiesce(); } });
    const ocr = createOcrWorker(deps);
    lifetime.add({ dispose: () => ocr.terminate() });
    const service = createServiceContext({ deps, generation: createGenerationService({ deps }), diagrams: createDiagramService({ deps }), extraction: createExtractionService({ deps, office, ocr }) });
    const router = createToolRouter({ scope, service });
    const { McpServer } = await deps.importPublic("@modelcontextprotocol/sdk/server/mcp.js");
    const { StdioServerTransport } = await deps.importPublic("@modelcontextprotocol/sdk/server/stdio.js");
    const z = deps.requirePublic("zod/v4");
    const server = new McpServer({ name: "mira-documents", version: "1.0.0" });
    const transport = new StdioServerTransport();
    lifetime.add({ dispose: () => transport.close() });
    let closing = false;
    const shutdown = () => {
      // One cached root-lifetime join; EOF, transport closure and signals
      // all initiate the same join and cannot restart it, and the root close
      // happens exactly once after the dependent owners settle.
      if (closing) return;
      closing = true;
      void lifetime.join().then((failures) => {
        if (failures.length) process.exitCode = 1;
        return transport.close();
      }).catch(() => { process.exitCode = 1; });
    };
    process.once("SIGTERM", () => shutdown());
    process.once("SIGINT", () => shutdown());
    // The pinned stdio transport does not listen for stdin EOF itself; the
    // entrypoint initiates the same cached shutdown join when it happens.
    process.stdin.on("end", () => shutdown());
    const descriptions = {
      documents_list_documents: "List documents in the confined document workspace.",
      documents_read_document: "Extract readable content from a document.",
      documents_ocr_document: "OCR an image or scanned PDF locally.",
      documents_write_document: "Generate a downloadable text document with a relative output path. This does not save to the user’s folders. For an explicit filesystem request use host_write if available; otherwise explain the limitation.",
      documents_replace_in_document: "Replace exact text in a listed document input by path and return a new download. This cannot modify a host file or a previous download in place.",
      documents_create_word_document: "Create a Word DOCX.",
      documents_create_spreadsheet: "Create an Excel XLSX workbook.",
      documents_create_presentation: "Create a PowerPoint PPTX.",
      documents_create_pdf: "Create a PDF from a title and paragraphs.",
      documents_create_flowchart: "Create a requested flowchart from nodes and edges. Supply two output filenames: svgPath (chart.svg) and mermaidPath (chart.mmd). The tool draws the diagram.",
      documents_create_svg_diagram: "Create a safe SVG diagram.",
    };
    // Modern config registration with the exact 11 bare private names; the
    // canonical documents_ signed name is mapped once from the trusted
    // registration closure, never from incoming arguments.  Strict shapes
    // reject extra fields at the wire.
    for (const bareName of TOOL_BARE_NAMES) {
      server.registerTool(bareName, {
        description: descriptions[`documents_${bareName}`],
        inputSchema: documentInputSchema(z, `documents_${bareName}`),
      }, (args) => router.call(publicDocumentToolName(bareName), args));
    }
    server.onclose = () => shutdown();
    await server.connect(transport);
    // Bounded diagnostics on stderr only; never a permit, secret or content.
    console.error("Mira documents MCP server ready; root=%s", root);
  } catch (bootstrapError) {
    // Bootstrap failure: join only the dependents actually constructed,
    // preserve the original error as primary and retain every dependent/root
    // cleanup failure in the aggregate cause.
    throw await settleBootstrapFailure(bootstrapError, lifetime ? lifetime.join() : Promise.resolve([]));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main().catch((error) => { console.error(error?.code ?? "DOCUMENT_SERVICE_EXITED"); process.exitCode = 1; });
