import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { posix } from "node:path";
import { validateDocumentEnvelope } from "./documents/result-envelope.mjs";

const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const names = new Set(["documents_list_documents", "documents_read_document", "documents_ocr_document", "documents_write_document", "documents_replace_in_document", "documents_create_word_document", "documents_create_spreadsheet", "documents_create_presentation", "documents_create_pdf", "documents_create_flowchart", "documents_create_svg_diagram"]);
const safe = (value) => typeof value === "string" && value.length && !value.startsWith("/") && value.split("/").every((part) => /^[A-Za-z0-9][A-Za-z0-9._ -]*$/.test(part));
// The selected output format table: expected output paths, MIME types and
// cardinality derive from the validated tool arguments alone.  The service
// router and this owner share the one table, so returned output claims are
// never the source of truth.
export const expectedDocumentOutputs = (tool, args) => {
  if (["documents_list_documents", "documents_read_document", "documents_ocr_document"].includes(tool)) return [];
  const one = (path, mediaType) => { if (!safe(path)) fail("MIRA_DOCUMENT_OUTPUT_INVALID"); return [{ relativePath: `outputs/${path}`, mediaType }]; };
  if (["documents_write_document", "documents_replace_in_document"].includes(tool)) return one(args.path, "text/plain");
  const fixed = { documents_create_word_document: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", documents_create_spreadsheet: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", documents_create_presentation: "application/vnd.openxmlformats-officedocument.presentationml.presentation", documents_create_pdf: "application/pdf", documents_create_svg_diagram: "image/svg+xml" };
  if (fixed[tool]) return one(args.path, fixed[tool]);
  if (tool === "documents_create_flowchart") {
    if (!safe(args.svgPath) || !safe(args.mermaidPath) || args.svgPath === args.mermaidPath) fail("MIRA_DOCUMENT_OUTPUT_INVALID");
    return [{ relativePath: `outputs/${args.svgPath}`, mediaType: "image/svg+xml" }, { relativePath: `outputs/${args.mermaidPath}`, mediaType: "text/plain" }];
  }
  fail("MIRA_DOCUMENT_TOOL_INVALID");
};
const permitPayload = (permit) => { try { const value = JSON.parse(Buffer.from(permit.split(".")[0], "base64url").toString("utf8")); if (!value || typeof value.operationId !== "string" || typeof value.invocationId !== "string") throw new Error(); return value; } catch { fail("MIRA_DOCUMENT_SCOPE_INVALID"); } };
// The actual private response is bounded once, with the complete 32MiB JSON
// ceiling, before it is parsed and accepted — an oversized or malformed
// body is a transport failure, never an unbounded materialization.
const ENVELOPE_LIMIT = 32 * 1024 * 1024;
const responseText = async (response) => {
  if (!response || !response.body && typeof response.json !== "function") fail("MIRA_DOCUMENT_TRANSPORT_INVALID");
  let text;
  if (response.body) {
    const reader = response.body.getReader();
    const chunks = []; let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > ENVELOPE_LIMIT) fail("MIRA_DOCUMENT_TRANSPORT_INVALID");
        chunks.push(Buffer.from(value));
      }
    } finally {
      try { reader.releaseLock(); } catch {}
    }
    text = Buffer.concat(chunks).toString("utf8");
  } else {
    text = JSON.stringify(await response.json());
  }
  let value;
  try { value = JSON.parse(text); } catch { fail("MIRA_DOCUMENT_TRANSPORT_INVALID"); }
  if (!plain(value) || Object.keys(value).length !== 1 || !(typeof value.plain_text_response === "string" || typeof value.error === "string")) fail("MIRA_DOCUMENT_TRANSPORT_INVALID");
  return value.plain_text_response ?? value.error;
};

export function createDocumentService({ scopes, artifacts, privateTools, readPrivateTools, assertIncarnation = () => {}, retirementSignal } = {}) {
  if (!scopes || typeof scopes.begin !== "function" || !artifacts || typeof artifacts.stage !== "function" || typeof artifacts.publishMany !== "function" || typeof privateTools !== "function" || typeof readPrivateTools !== "function" || typeof assertIncarnation !== "function") fail("MIRA_DOCUMENT_SERVICE_INVALID");
  let retiring = false, initialized = false; const pending = new Set();
  const live = () => { if (retiring) fail("MIRA_DOCUMENT_SERVICE_RETIRED"); retirementSignal?.throwIfAborted(); assertIncarnation(); };
  const track = (work) => { pending.add(work); work.finally(() => pending.delete(work)).catch(() => {}); return work; };
  async function invoke(scope, tool, args, entries) {
    const manifest = await scope.prepareInputs(entries); const permit = scope.mint({ toolName: tool, args, inputManifestSha256: manifest.sha256 });
    const ids = permitPayload(permit), outputs = expectedDocumentOutputs(tool, args); let response;
    const staged = [];
    try {
      response = await scope.track(privateTools({ tool, params: { ...args, __mira_operation_scope: permit } }, { signal: scope.signal }));
      const envelope = validateDocumentEnvelope(JSON.parse(await responseText(response)), { operationId: ids.operationId, invocationId: ids.invocationId, toolName: tool, outputs });
      if (!envelope.ok || !outputs.length) return Object.freeze({ text: envelope.text, extraction: envelope.extraction, artifacts: Object.freeze([]), ok: envelope.ok, errorCode: envelope.errorCode });
      const operation = scope.resolveArtifactOperation(scope.parentOperationId), retention = operation.references.some((ref) => ref.kind === "conversation") ? "conversation" : operation.references.length ? "project" : "temporary";
      // Only the download name is a leaf. The verified path still identifies
      // the scoped bytes; separate artifact IDs keep equal leaf names distinct.
      // Retain each stage for cleanup before starting the next one.
      for (const output of envelope.outputs) {
        staged.push(await artifacts.stage({
          owner: "projects-rag", mediaType: output.mediaType, fileName: posix.basename(output.relativePath),
          retention, sourceRevision: operation.sourceRevision, operationId: operation.operationId,
        }));
      }
      for (let index = 0; index < staged.length; index++) { const bytes = await manifest.readOutput(envelope.outputs[index].relativePath); const hash = createHash("sha256").update(bytes).digest("hex"); if (bytes.byteLength !== envelope.outputs[index].bytes || hash !== envelope.outputs[index].sha256) fail("MIRA_DOCUMENT_OUTPUT_INVALID"); await writeFile(staged[index].outputPath, bytes, { flag: "wx", mode: 0o600 }); }
      const published = await artifacts.publishMany(staged.map((stage, index) => ({ id: stage.id, expected: { revision: 1, operationId: operation.operationId, bytes: envelope.outputs[index].bytes, sha256: envelope.outputs[index].sha256, mediaType: envelope.outputs[index].mediaType } })));
      return Object.freeze({ text: envelope.text, extraction: envelope.extraction, artifacts: Object.freeze(published), ok: true, errorCode: null });
    } catch (error) {
      scope.markCleanupDebt(error);
      // Staged outputs the owner already knows about are cleaned through the
      // authenticated failMany once the operation's writers settle; a failed
      // cleanup is additional debt, never a clean continuation.  A successful
      // publishMany has moved every staged record to ready, so only a failure
      // before its settlement leaves staging records behind.
      if (staged.length) {
        try { await artifacts.failMany(staged.map((stage) => stage.id), { owner: "projects-rag", operationId: scope.parentOperationId }); }
        catch (cleanupError) { scope.markCleanupDebt(cleanupError); }
      }
      throw error;
    }
  }
  return Object.freeze({
    async initialize(signal) { live(); if (initialized) return; const value = await readPrivateTools({ signal }); const listed = Array.isArray(value?.data) ? value.data.map((item) => item?.name ?? item?.display_name ?? item?.tool) : Array.isArray(value) ? value.map((item) => item?.name ?? item?.display_name ?? item?.tool) : []; if ([...names].some((name) => !listed.includes(name))) fail("MIRA_DOCUMENT_DISCOVERY_INVALID"); initialized = true; },
    execute(ref, { tool, args, kind = "tool" } = {}, signal) { return track((async () => { live(); if (!initialized || !names.has(tool) || !plain(args) || !["tool", "source", "ui"].includes(kind)) fail("MIRA_DOCUMENT_SERVICE_INVALID"); const scope = await scopes.begin({ kind, ref, toolName: tool, args, signal }); try { return await invoke(scope, tool, args); } finally { await scope.finish(); } })()); },
    extract(ref, { input, name } = {}, signal) { return track((async () => { live(); if (!initialized || !input || typeof name !== "string") fail("MIRA_DOCUMENT_SERVICE_INVALID"); const kind = input.source ? "source" : "ui", tool = "documents_read_document", viewName = input.source ? `${input.source.ownerKind}/${input.source.ownerId}/${input.source.name}` : `attachments/${name}`; const args = { path: viewName }; const scope = await scopes.begin({ kind, ref, toolName: tool, args, signal }); try { return await invoke(scope, tool, args, [{ viewName, lease: input }]); } finally { await scope.finish(); } })()); },
    definitions() { return Object.freeze([...names].sort()); },
    beginRetire() { retiring = true; },
    async quiesce() { const results = await Promise.allSettled([...pending]); const failure = results.find((item) => item.status === "rejected"); if (failure) throw failure.reason; },
  });
}
