import {discoveryOwner} from "./tool-discovery.mjs";
import {localAssistance} from "./local-assistance.mjs";
// First-party bindings only. Owners prepare calls, never consume claims or
// create receipts. No runtime mutator or user-provided handler is exposed.
const invalid = () => Object.assign(new Error("MIRA_TOOL_MANAGED_INVALID"), { status:503, code:"MIRA_TOOL_MANAGED_INVALID" });

export function bindOwners(entries,scope,connections,helper) {
  const byName = new Map(), reserved = new Set();
  for (const {name, definition, prepare, enabled = true} of entries) {
    if (!name || typeof name !== "string" || reserved.has(name) || typeof enabled !== "boolean") throw invalid();
    reserved.add(name);
    if (!enabled) continue;
    if (typeof prepare !== "function") throw invalid();
    const snapshot = definition && structuredClone(definition);
    byName.set(name, Object.freeze({name, definition:snapshot, prepare}));
  }
  return Object.freeze({
    scope,connections,helper,
    definitions: () => Object.freeze([...byName.values()].map(({name, definition}) => {
      if (definition?.name !== name) throw invalid();
      return structuredClone(definition);
    })),
    get: name => byName.get(name)?.prepare,
    reserved: name => reserved.has(name)
  });
}

export function managedOwners({projectsRag, hostShield, miracle, mirabile,codeSeam,delegation,mcpConnections}) {
  const host = hostShield?.toolDefinitions;
  if (host !== undefined && (!Array.isArray(host) || host.length !== 4)) throw invalid();
  const coding=codeSeam?.bindings()??[];
  const helper=delegation && localAssistance(delegation);
  return bindOwners([
    {name:"search_project_sources", definition:projectsRag?.retrieval?.toolDefinition, prepare:search},
    ...["host_list","host_read","host_write","host_run"].map((name,i) => ({name, definition:host?.[i], prepare:hostOperation})),
    {name:"mira_context_recall", definition:miracle?.recallDefinition, prepare:recall},
    {name:"mira_specialist", definition:mirabile?.toolDefinition, prepare:specialist},
    ...(helper?[helper]:[]), ...coding, ...(mcpConnections?[discoveryOwner]:[])
  ],codeSeam && Object.freeze({names:Object.freeze(coding.map(item=>item.name)),capture:codeSeam.capture,isLinked:codeSeam.isLinked}),mcpConnections,helper);
}

// A registered external connection is not a bundled default. Bind only
// the reviewed tool revision captured by this particular submission.
export function externalOwner(binding) {
  return ({args,consumed})=>({
    ownerCall:signal=>binding.execute(args,signal,consumed.call?.piCallId),
    project:({content,structuredContent,isError})=>({content,structuredContent,isError:Boolean(isError)}),
    failureText:"The last operation failed."
  });
}

const FAILURE_TEXT = Object.freeze({
  host: "The host operation could not be completed.",
  search: "The source search could not be completed.",
  recall: "The context recall could not be completed.",
  recallUnavailable: "Context recall is currently unavailable.",
  specialist: "The specialist operation could not be completed.",
});

function search({ args, consumed, projectsRag, request, searchThreads }) {
  let ownerCall, project, failureText;
  if (args.scope === "threads") {
    ownerCall = signal => searchThreads(consumed.ref, args, request.threadHeaders, signal);
    failureText = "Could not search earlier chats.";
    project = results => ({ content: [{ type: "text", text: results.length
      ? JSON.stringify(results) : "No matching thread in this chat’s scope." }], isError: false, structuredContent: { results } });
    return { ownerCall, project, failureText };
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
  return { ownerCall, project, failureText };
}

function hostOperation({ validated, consumed, hostShield, args }) {
  let ownerCall, project, failureText;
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
  return { ownerCall, project, failureText };
}

function recall({ live, args }) {
  let ownerCall, project, failureText;
  // The exact active persona slot's actual public product binding (T12);
  // no shared miracle.recall method exists. Disabling MIRACLE gives a
  // bounded unavailable result without reading another session.
  const memory = live.admission?.binding?.memory;
  if (!memory || typeof memory.recallAfterClaim !== "function") return { failureText: FAILURE_TEXT.recallUnavailable };
  ownerCall = (signal) => memory.recallAfterClaim(args, signal);
  failureText = FAILURE_TEXT.recall;
  project = (result) => ({ content: Object.freeze([{ type: "text", text: JSON.stringify(result) }]), isError: false, structuredContent: result });
  return { ownerCall, project, failureText };
}

function specialist({ consumed, args, mirabile, artifactLinks }) {
  let ownerCall, project, failureText;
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
  return { ownerCall, project, failureText };
}
