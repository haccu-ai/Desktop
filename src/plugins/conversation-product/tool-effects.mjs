// T03/T11/T12 — claimed tool-effect dispatch.
//
// The C-R15 registry (tool-handoff.mjs) owns claims, groups and cells. This
// owner performs the one dispatch per consumed claim: consume the claim
// synchronously before the first await (T11/C-R14), resolve the canonical
// parent through C-R12, track the actual dispatch promise through the exact
// operation before awaiting (T11), normalize the actual owner result into the
// exact MCP CallToolResult / stock response object (T12/T08), record the
// canonical receipt once through recordEffect before returning the browser
// projection (T03/T07). An ordinary failed-but-settled owner call is the
// canonical isError:true result, never a manufactured cleanup debt (R04-K).
// Unknown names never fall through to a generic object method, a
// native tool proxy or an extra MCP client. No peer private file/module/Map is
// accessed; the registry and the public owners are the only seams.
import { normalizeStockResult, assertBoundedJson, TOOL_HANDOFF_LIMITS_AND_RESULTS } from "./tool-handoff.mjs";
import { stockMcpResult, stockServerResult } from "./tool-result-wire.mjs";

const fail = (code, status) => Object.assign(new Error(code), { code, status });
const ENVELOPE = TOOL_HANDOFF_LIMITS_AND_RESULTS.maxEnvelopeBytes;
const NAME_BYTES = TOOL_HANDOFF_LIMITS_AND_RESULTS.maxNameBytes;

// Allow-listed safe failure messages: the raw exception/stack/provider
// response is never serialized into a receipt (T12).
const FAILURE_TEXT = Object.freeze({
  host: "The host operation could not be completed.",
  search: "The source search could not be completed.",
  recall: "The context recall could not be completed.",
  recallUnavailable: "Context recall is currently unavailable.",
  specialist: "The specialist operation could not be completed.",
  llama: "The local model tool could not be completed.",
  envelope: "The tool result exceeded its bounded envelope.",
});

// DP18 frozen service configuration: the configured Documents registrations
// (canonical documents_ signed names). Their signed scope and staging
// contract belong to the Documents compiler (T03); Web rows pass their
// parameters through the private llama /tools once.
const DOCUMENT_TOOLS = new Set(Object.freeze([
  "documents_list_documents", "documents_read_document", "documents_ocr_document",
  "documents_write_document", "documents_replace_in_document",
  "documents_create_word_document", "documents_create_spreadsheet",
  "documents_create_presentation", "documents_create_pdf",
  "documents_create_flowchart", "documents_create_svg_diagram",
]));

const escapeLinkText = (text) => text.replace(/[\\[\]]/g, (match) => `\\${match}`);
// One text link per actual published ready ArtifactRef, in provider order
// (T12/C-R9 escaping). Only owner-returned refs enter this list.
const artifactLinks = (artifacts) => (Array.isArray(artifacts) ? artifacts : [])
  .filter((ref) => ref && typeof ref === "object" && typeof ref.id === "string" && typeof ref.fileName === "string")
  .map((ref) => Object.freeze({ type: "text", text: `[${escapeLinkText(ref.fileName)}](/_runtime/artifacts/${ref.id}/download)` }));

function validateRequest(request, nameField, argsField) {
  const wireId = request?.wireId, turnToken = request?.turnToken, claim = request?.claim;
  const name = request?.[nameField], argumentsObject = request?.[argsField], signal = request?.signal;
  if (typeof wireId !== "string" || !wireId || typeof turnToken !== "string" || !turnToken
    || typeof claim !== "string" || !claim || typeof name !== "string" || !name
    || Buffer.byteLength(name, "utf8") > NAME_BYTES
    || !argumentsObject || typeof argumentsObject !== "object" || Array.isArray(argumentsObject)
    || (signal !== undefined && !(signal instanceof AbortSignal))) throw fail("MIRA_TOOL_EFFECT_INVALID", 400);
  return Object.freeze({ wireId, turnToken, claim, name, arguments: argumentsObject, signal });
}

// The effect is aborted by the registry's tracked cancellation (group
// deadline/retirement) or the browser request abort, through the actual
// parent/owner law; neither releases a primary use (C-R14).
function composeSignal(registrySignal, requestSignal) {
  const signals = [registrySignal, requestSignal].filter((value) => value instanceof AbortSignal);
  if (!signals.length) return undefined;
  return signals.length === 1 ? signals[0] : AbortSignal.any(signals);
}

export function createToolEffects({ searchThreads, handoff, hostShield, projectsRag, miracle, mirabile, privateTools }) {
  const invalid = fail("MIRA_TOOL_EFFECTS_COMPOSITION_INVALID", 503);
  if (!handoff || typeof handoff.consumeClaim !== "function" || typeof handoff.resolveLiveRun !== "function" || typeof handoff.recordEffect !== "function") throw invalid;
  if (!hostShield?.execute || !projectsRag?.retrieval?.search || !projectsRag?.documents?.execute || !mirabile?.executeOptional) throw invalid;
  if (typeof privateTools !== "function" || !miracle || typeof miracle !== "object") throw invalid;

  const record = (token, result) => {
    handoff.recordEffect(token, Object.freeze(result));
    return result;
  };

  // T11: register the actual dispatch promise through the exact operation
  // parent before awaiting it.
  const tracked = (live, ownerCall, effectSignal) => {
    const work = Promise.resolve().then(() => ownerCall(effectSignal));
    live.operation.track(work);
    return work;
  };

  // A canonical bounded isError:true receipt (T12): one allow-listed safe
  // message, the original failure retained with its owning cleanup report.
  // Recording requires the exact consumed cell token; a consumed claim always
  // gets exactly one receipt, never zero and never two.
  const managedFailure = (name, claim, text, receiptToken) => {
    const content = Object.freeze([{ type: "text", text }]);
    const callToolResult = Object.freeze({ content, isError: true });
    const details = Object.freeze({ provenance: "managed_mira", effectVerified: true, toolName: name, invocationId: claim });
    const wire = stockMcpResult(callToolResult);
    return record(receiptToken, { rawResult: wire.rawResult, content, isError: true, details, callToolResult });
  };

  async function executeManaged(request) {
    const validated = validateRequest(request, "name", "arguments");
    if (request.recovery) validated.signal?.throwIfAborted();
    const consumed = handoff.consumeClaim({ wireId: validated.wireId, turnToken: validated.turnToken, claim: validated.claim, class: "managed_mira", name: validated.name, arguments: validated.arguments, recovery: request.recovery === true });
    if (consumed.recovered || consumed.notDispatched) return consumed.recovered ?? consumed;
    const live = handoff.resolveLiveRun(consumed.ref);
    const effectSignal = composeSignal(consumed.signal, validated.signal);
    const args = consumed.arguments;
    // The exact dispatch table (T12): the sole owner call after consumeClaim.
    let ownerCall, project, failureText;
    switch (validated.name) {
      case "host_list":
      case "host_read":
      case "host_write":
      case "host_run": {
        // R04-L: the public Host kind is exactly run; no host_run alias.
        const kind = validated.name.slice("host_".length);
        ownerCall = (signal) => hostShield.execute(consumed.ref, { kind, args }, signal);
        failureText = FAILURE_TEXT.host;
        project = (result) => {
          if (kind === "run") {
            const text = `exit: ${result.commandExitCode === null ? "null" : String(result.commandExitCode)}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`;
            return {
              content: Object.freeze([{ type: "text", text }]),
              isError: !(result.outcome === "completed" && result.effectSettled === true),
              structuredContent: Object.freeze({ outcome: result.outcome, errorCode: result.errorCode ?? null, outputTruncated: result.outputTruncated === true }),
            };
          }
          const structuredContent = kind === "write"
            ? Object.freeze({ path: result.path, bytes: result.bytes, committed: result.committed === true })
            : Object.freeze({ path: result.path, truncated: result.truncated === true });
          return { content: Object.freeze([{ type: "text", text: result.text }]), isError: false, structuredContent };
        };
        break;
      }
      case "search_project_sources": {
        if (args.scope === "threads") {
          ownerCall = signal => searchThreads(consumed.ref, args, request.threadHeaders, signal);
          failureText = "Could not search earlier chats.";
          project = results => ({ content: [{ type: "text", text: results.length
            ? JSON.stringify(results) : "No matching thread in this chat’s scope." }], isError: false, structuredContent: { results } });
          break;
        }
        const { scope, ...documentArgs } = args;
        ownerCall = (signal) => projectsRag.retrieval.search(consumed.ref, documentArgs, signal);
        failureText = FAILURE_TEXT.search;
        project = (result) => {
          const rows = Array.isArray(result?.results) ? result.results : [];
          const text = rows.length === 0
            ? "No indexed passage matched. A source may still be indexing; check Sources, or read a small source directly."
            : rows.map((row, index) => {
              const origin = row?.origin && typeof row.origin.type === "string" && typeof row.origin.name === "string" ? `${row.origin.type}: ${row.origin.name} — ` : "";
              const location = typeof row?.location === "string" && row.location ? ` — ${row.location}` : "";
              return `[${index + 1}] ${origin}${row.source}${location}\n${row.text}`;
            }).join("\n\n") + "\n\nCite claims using the filename and page, slide, sheet or section shown above.";
          // MCP CallToolResult.structuredContent must be a JSON object (record);
          // an array is rejected by the pinned stock MCP client (T12).
          return { content: Object.freeze([{ type: "text", text }]), isError: false, structuredContent: Object.freeze({ results: rows }) };
        };
        break;
      }
      case "mira_context_recall": {
        // The exact active persona slot's actual public product binding (T12);
        // no shared miracle.recall method exists. Disabling MIRACLE gives a
        // bounded unavailable result without reading another session.
        const memory = live.admission?.binding?.memory;
        if (!memory || typeof memory.recallAfterClaim !== "function") return managedFailure(validated.name, validated.claim, FAILURE_TEXT.recallUnavailable, consumed.receiptToken);
        ownerCall = (signal) => memory.recallAfterClaim(args, signal);
        failureText = FAILURE_TEXT.recall;
        project = (result) => ({ content: Object.freeze([{ type: "text", text: JSON.stringify(result) }]), isError: false, structuredContent: result });
        break;
      }
      case "mira_specialist": {
        ownerCall = (signal) => mirabile.executeOptional(consumed.ref, args, signal);
        failureText = FAILURE_TEXT.specialist;
        project = (result) => {
          if (result?.action === "generate_image") {
            const artifacts = Array.isArray(result.artifacts) ? result.artifacts : [];
            return {
              content: Object.freeze([Object.freeze({ type: "text", text: result.text }), ...artifactLinks(artifacts)]),
              isError: false,
              structuredContent: Object.freeze({ action: result.action, text: result.text, artifacts: Object.freeze(artifacts) }),
              artifactRefs: Object.freeze(artifacts.filter((ref) => ref && typeof ref.id === "string").map((ref) => ref.id)),
            };
          }
          return { content: Object.freeze([{ type: "text", text: result.text }]), isError: false,
            structuredContent: Object.freeze({ action: args.action, text: result.text }) };
        };
        break;
      }
      default:
        throw fail("MIRA_TOOL_EFFECT_NAME_UNKNOWN", 409);
    }
    const details = Object.freeze({ provenance: "managed_mira", effectVerified: true, toolName: validated.name, invocationId: validated.claim });
    let work;
    try { work = tracked(live, ownerCall, effectSignal); }
    catch { return managedFailure(validated.name, validated.claim, failureText, consumed.receiptToken); }
    let ownerResult;
    try { ownerResult = await work; }
    catch (error) {
      if (validated.name.startsWith("host_") && error?.code === "HOST_SCOPE_DENIED") {
        failureText = error.reason === "not-included"
          ? "This folder is not included. Add it in Settings → Security before trying again. Full access still respects your folder choices."
          : "The shield did not allow this operation. Check the chat’s shield and the folder’s access in Settings → Security.";
      }
      if (validated.name === "host_read") {
        // Host Shield owns validation of the pinned vendor diagnostic.
        if (error?.code === "HOST_READ_RANGE_OUTSIDE" &&
            typeof error.publicRangeMessage === "string" && error.publicRangeMessage.length <= 128)
          failureText = error.publicRangeMessage;
        if (error?.code === "HOST_READ_RANGE_BYTES")
          failureText = "Requested range exceeds maxBytes. Increase maxBytes or request fewer lines.";
      }
      return managedFailure(validated.name, validated.claim, failureText, consumed.receiptToken);
    }
    let projected;
    try { projected = project(ownerResult); }
    catch { return managedFailure(validated.name, validated.claim, failureText, consumed.receiptToken); }
    try {
      const callToolResult = projected.structuredContent !== undefined
        ? Object.freeze({ content: projected.content, isError: projected.isError, structuredContent: projected.structuredContent })
        : Object.freeze({ content: projected.content, isError: projected.isError });
      // Whole envelope/depth bounds remain T02: excess is a bounded failure,
      // never an accepted partial artifact/image list.
      assertBoundedJson(callToolResult, ENVELOPE);
      const receivedDetails = projected.artifactRefs
        ? Object.freeze({ ...details, artifactRefs: projected.artifactRefs })
        : details;
      const wire = stockMcpResult(callToolResult);
      return record(consumed.receiptToken, { rawResult: wire.rawResult, content: projected.content, isError: projected.isError, details: receivedDetails, callToolResult });
    } catch {
      return managedFailure(validated.name, validated.claim, FAILURE_TEXT.envelope, consumed.receiptToken);
    }
  }

  async function executeLlama(request) {
    const validated = validateRequest(request, "tool", "params");
    if (request.recovery) validated.signal?.throwIfAborted();
    const consumed = handoff.consumeClaim({ wireId: validated.wireId, turnToken: validated.turnToken, claim: validated.claim, class: "llama_mcp", name: validated.name, arguments: validated.arguments, recovery: request.recovery === true });
    if (consumed.recovered || consumed.notDispatched) return consumed.recovered ?? consumed;
    const live = handoff.resolveLiveRun(consumed.ref);
    const effectSignal = composeSignal(consumed.signal, validated.signal);
    const args = consumed.arguments;
    const details = Object.freeze({ provenance: "llama_mcp", effectVerified: true, toolName: validated.name, invocationId: validated.claim });
    const failure = (text) => {
      const content = Object.freeze([{ type: "text", text }]);
      const response = Object.freeze({ error: text });
      const wire = stockServerResult(response);
      return record(consumed.receiptToken, { rawResult: wire.rawResult, content, isError: true, details, response });
    };
    // Documents uses the signed operation scope and staging contract from the
    // Documents compiler; every other llama_mcp tool goes once through the
    // existing private llama /tools (T03).
    const isDocument = DOCUMENT_TOOLS.has(validated.name);
    let ownerCall, project;
    if (isDocument) {
      ownerCall = (signal) => projectsRag.documents.execute(consumed.ref, { tool: validated.name, args, kind: "tool" }, signal);
      // The stock response object actually sent to the stock caller: the
      // documents envelope text as the stock text-tool projection.
      project = (result) => ({
        content: Object.freeze([Object.freeze({ type: "text", text: result.text }), ...artifactLinks(result?.artifacts)]),
        isError: result.ok !== true,
        response: result.ok === true ? Object.freeze({ plain_text_response: result.text }) : Object.freeze({ error: result.text }),
      });
    } else {
      ownerCall = (signal) => privateTools({ tool: validated.name, params: args, signal, searchTurn: live.searchTurn, onSearchVerification: request.onSearchVerification });
      // The raw private llama /tools response object is the stock projection
      // input; its error field is the canonical server error state.
      project = (response) => {
        const isError = !!response && typeof response === "object" && typeof response.error === "string";
        const wire = stockServerResult(response);
        return { content: normalizeStockResult(wire.rawResult), isError, response };
      };
    }
    let work;
    try { work = tracked(live, ownerCall, effectSignal); }
    catch { return failure(FAILURE_TEXT.llama); }
    let projected;
    try { projected = project(await work); }
    catch { return failure(FAILURE_TEXT.llama); }
    try { assertBoundedJson(projected.response, ENVELOPE); }
    catch { return failure(FAILURE_TEXT.envelope); }
    const wire = stockServerResult(projected.response);
    return record(consumed.receiptToken, { rawResult: wire.rawResult, content: projected.content, isError: projected.isError, details, response: projected.response });
  }

  return Object.freeze({ executeLlama, executeManaged });
}
