import {managedOwners,externalOwner} from "./managed-owners.mjs";
// T13 — exact private/public native discovery boundary; T08 — initial tool
// inventory binding; T09 — immutable ordered definitions plus digest.
//
// readInventory awaits the single root-provided readPrivateTools({signal})
// (the pinned llama GET /tools returns an ARRAY of server_tool rows, not a
// {tools:[...]} wrapper), applies the existing 32MiB/depth-64 bounds, and
// validates the exact vendor row shape:
//   {display_name, tool, type, permissions:{write}, uses_cwd,
//    definition:{type:"function",function:{name,description,parameters}}}
// with name/definition.name agreement. native keeps only the DP18 configured
// Documents/Web MCP registrations (MCP name = configured server name +
// underscore + discovered tool name) in vendor order; non-MCP native
// host/file/shell rows are dropped (their residuals belong to Host Shield).
// Duplicate/mismatched names, an unexpected MCP namespace, a malformed row or
// a missing required registration project to the explicit unavailable status
// (never a healthy empty inventory), with the original diagnostic retained.
//
// For each Documents row only the public schema is copied: the reserved
// __mira_operation_scope property and its required-list entry are removed,
// all other constraints and vendor row fields are preserved, and the private
// discovery result is never mutated. Web rows retain their selected public
// schema. Native rows keep the vendor outer DTO with only that substitution.
//
// capture({tools, signal}) performs T08 classification: an eligible known
// managed/native name must match the server's public parameter schema
// (canonical-JSON equality) and then uses the server class/owner; a reserved
// intrinsic/known-but-disabled name rejects and never falls through to
// external; while nativeState is unavailable a requested reserved
// native/service name rejects 503; every other stock-advertised name is
// browser_external_mcp with its captured public schema. The returned digest
// is the SHA-256 of the RFC8785 canonical serialization of the ordered
// records {name,description,parameters,class} (T09).
//
// validateGroupArguments (T13 claim-integrity residual): before any canonical
// tool group is published, the actual public Pi validateToolArguments runs on
// a clone of each complete ordinary argument object; a changed/coerced result
// or a validation failure rejects the group as malformed. No second coercion
// table, no defaults, no mutation of the raw canonical digest.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {planDiscovery} from "./tool-discovery.mjs";
import { validateToolArguments } from "@earendil-works/pi-ai";
import { canonicalizeRfc8785 } from "./browser-path.mjs";
import { TOOL_HANDOFF_LIMITS_AND_RESULTS } from "./tool-handoff.mjs";

const LIMITS = TOOL_HANDOFF_LIMITS_AND_RESULTS;
const fail = (code, status) => Object.assign(new Error(code), { code, status });
const sha256 = (value) => createHash("sha256").update(value, "utf8").digest("hex");
const utf8 = (value) => Buffer.byteLength(value, "utf8");
const MANAGED_CLASS = "managed_mira";
const LLAMA_CLASS = "llama_mcp";
const EXTERNAL_CLASS = "browser_external_mcp";
const OPERATION_SCOPE = "__mira_operation_scope";

// DP18 frozen service configuration: the configured server name plus its
// discovered tool names; the full MCP name is server + "_" + tool. The web
// bare names come from the delivered mira-web service.
const CONFIGURED_SERVICES = Object.freeze({
  documents: Object.freeze(["list_documents", "read_document", "ocr_document", "write_document",
    "replace_in_document", "create_word_document", "create_spreadsheet", "create_presentation",
    "create_pdf", "create_flowchart", "create_svg_diagram"]),
  web: Object.freeze(["search_web", "fetch_web_page"]),
});
const CONFIGURED_NAMES = new Map();
for (const [server, tools] of Object.entries(CONFIGURED_SERVICES)) {
  for (const tool of tools) CONFIGURED_NAMES.set(`${server}_${tool}`, server);
}
// Exact pinned vendor row shape (server-tools.cpp to_json).
const ROW_KEYS = Object.freeze(["definition", "display_name", "permissions", "tool", "type", "uses_cwd"]);
const DEFINITION_KEYS = Object.freeze(["function", "type"]);
const FUNCTION_KEYS = Object.freeze(["description", "name", "parameters"]);
// T08: each supplied body.tools item is a function tool with exactly
// name/description/parameters; unknown metadata fields claiming
// owner/class/cwd/transport authority are rejected.
const SUPPLIED_KEYS = Object.freeze(["description", "name", "parameters"]);
// T08 item spec: the flat pinned shape, or the stock vendor's OpenAI function
// wrapper ({type:"function", function:{...}}) — the vendor's native tool format.
const suppliedSpec = (item) => {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const keys = Object.keys(item).sort();
  const source = isDeepStrictEqual(keys, [...SUPPLIED_KEYS]) ? item
    : isDeepStrictEqual(keys, [...DEFINITION_KEYS]) && item.type === "function" && item.function && typeof item.function === "object" && !Array.isArray(item.function) && isDeepStrictEqual(Object.keys(item.function).sort(), [...FUNCTION_KEYS]) ? item.function
    : null;
  if (!source) return null;
  const { name, description, parameters } = source;
  if (typeof name !== "string" || !name || typeof description !== "string"
    || !parameters || typeof parameters !== "object" || Array.isArray(parameters)) return null;
  return { name, description, parameters };
};

const deepFreeze = (value) => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
};
const plainCopy = (value) => JSON.parse(JSON.stringify(value));

const boundedEnvelope = (value, code) => {
  try {
    const canonical = canonicalizeRfc8785(value);
    if (utf8(canonical) > LIMITS.maxEnvelopeBytes) throw fail(code, 413);
    return undefined;
  } catch (error) {
    if (error?.code) throw error;
    throw fail(code, 400);
  }
};

// T02 JSON depth bound (maximum nesting, not node count).
const depthBounded = (value) => {
  let depth = 0, ok = true;
  const walk = (node) => {
    if (!ok) return;
    depth += 1;
    if (depth > LIMITS.maxJsonDepth) { ok = false; return; }
    if (node && typeof node === "object") {
      for (const child of Array.isArray(node) ? node : Object.values(node)) {
        walk(child);
        if (!ok) break;
      }
    }
    depth -= 1;
  };
  walk(value);
  return ok;
};

const validateVendorRow = (row) => {
  if (!row || typeof row !== "object" || Array.isArray(row)) return false;
  const hasServer = Object.hasOwn(row, "mcp_server");
  if (hasServer) {
    const expected = row.tool === "web_browser_control" ? "web" : CONFIGURED_NAMES.get(row.tool);
    if (row.type !== "mcp" || !expected || row.mcp_server !== expected) return false;
  }
  if (!isDeepStrictEqual(Object.keys(row).filter(key => key !== "mcp_server").sort(), ROW_KEYS)) return false;
  if (typeof row.display_name !== "string" || !row.display_name) return false;
  if (typeof row.tool !== "string" || !row.tool || utf8(row.tool) > LIMITS.maxNameBytes) return false;
  if (typeof row.type !== "string" || !row.type) return false;
  if (!row.permissions || typeof row.permissions !== "object" || Array.isArray(row.permissions)
    || !isDeepStrictEqual(Object.keys(row.permissions), ["write"])
    || typeof row.permissions.write !== "boolean") return false;
  if (typeof row.uses_cwd !== "boolean") return false;
  if (!row.definition || typeof row.definition !== "object" || Array.isArray(row.definition)
    || !isDeepStrictEqual(Object.keys(row.definition).sort(), [...DEFINITION_KEYS])
    || row.definition.type !== "function") return false;
  const fn = row.definition.function;
  if (!fn || typeof fn !== "object" || Array.isArray(fn)
    || !isDeepStrictEqual(Object.keys(fn).sort(), [...FUNCTION_KEYS])
    || typeof fn.name !== "string" || fn.name !== row.tool
    || typeof fn.description !== "string"
    || !fn.parameters || typeof fn.parameters !== "object" || Array.isArray(fn.parameters)) return false;
  return true;
};

// Documents public schema: copy only, strip the reserved operation-scope
// property (under properties) and its required-list entry, preserve every
// other constraint.
const publicDocumentsParameters = (parameters) => {
  const schema = plainCopy(parameters);
  if (schema && typeof schema === "object" && !Array.isArray(schema)) {
    if (schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)) {
      delete schema.properties[OPERATION_SCOPE];
    }
    if (Array.isArray(schema.required)) {
      schema.required = schema.required.filter((key) => key !== OPERATION_SCOPE);
    }
  }
  return schema;
};

const publicNativeRow = (row) => {
  const server = CONFIGURED_NAMES.get(row.tool);
  const copy = plainCopy(row);
  delete copy.mcp_server;
  copy.definition.function.parameters = server === "documents"
    ? publicDocumentsParameters(row.definition.function.parameters)
    : plainCopy(row.definition.function.parameters); // R04-J: detached public copy, never the private reference
  return deepFreeze(copy);
};

const normalizeOwnerDefinition = (def, className) => {
  const parameters = def?.parameters ?? def?.inputSchema;
  if (!def || typeof def !== "object" || Array.isArray(def)
    || typeof def.name !== "string" || !def.name || utf8(def.name) > LIMITS.maxNameBytes
    || typeof def.description !== "string"
    || !parameters || typeof parameters !== "object" || Array.isArray(parameters)) {
    throw fail("MIRA_TOOL_MANAGED_INVALID", 503);
  }
  return Object.freeze({
    name: def.name, title: typeof def.title === "string" ? def.title : def.name,
    description: def.description, parameters: deepFreeze(plainCopy(parameters)), class: className,
  });
};

export function createToolProjection({ readPrivateTools, hostShield, projectsRag, miracle, mirabile, owners = managedOwners({hostShield, projectsRag, miracle, mirabile}) }) {
  if (typeof readPrivateTools !== "function") throw fail("MIRA_TOOL_PROJECTION_INVALID", 503);
  const managedDefinitions = Object.freeze(owners.definitions().map(def => normalizeOwnerDefinition(def, MANAGED_CLASS)));
  const managedNames = new Set(managedDefinitions.map(def => def.name));

  const unavailable = (diagnostic) => Object.freeze({
    nativeState: "unavailable", native: Object.freeze([]),
    managed: managedDefinitions, errorCode: "MIRA_TOOL_SERVICE_UNAVAILABLE",
    diagnostic: diagnostic === null ? null : Object.assign(new Error(String(diagnostic?.message ?? "MIRA_TOOL_SERVICE_UNAVAILABLE")), { code: "MIRA_TOOL_SERVICE_UNAVAILABLE", status: 503 }),
  });

  // T13 readInventory: one private request, exact row validation, DP18
  // configured-service filter, explicit unavailable projection.
  async function readInventory(signal) {
    signal?.throwIfAborted?.();
    let rows;
    try { rows = await readPrivateTools({ signal }); }
    catch (error) { return unavailable(error); }
    if (!Array.isArray(rows)) return unavailable(Object.assign(new Error("MIRA_TOOL_SERVICE_SHAPE"), { code: "MIRA_TOOL_SERVICE_SHAPE", status: 503 }));
    let canonical;
    try { canonical = canonicalizeRfc8785(rows); }
    catch { return unavailable(Object.assign(new Error("MIRA_TOOL_SERVICE_SHAPE"), { code: "MIRA_TOOL_SERVICE_SHAPE", status: 503 })); }
    if (utf8(canonical) > LIMITS.maxEnvelopeBytes || !depthBounded(rows)) {
      return unavailable(Object.assign(new Error("MIRA_TOOL_SERVICE_ENVELOPE"), { code: "MIRA_TOOL_SERVICE_ENVELOPE", status: 503 }));
    }
    for (const row of rows) if (!validateVendorRow(row)) {
      return unavailable(Object.assign(new Error("MIRA_TOOL_SERVICE_ROW"), { code: "MIRA_TOOL_SERVICE_ROW", status: 503 }));
    }
    const seen = new Set();
    const native = [];
    for (const row of rows) {
      if (row.type !== "mcp") continue; // non-MCP host/file/shell residuals: Host Shield
      if (row.tool === "web_browser_control") {
        if (seen.has(row.tool)) return unavailable(Object.assign(new Error("MIRA_TOOL_SERVICE_DUPLICATE"), { code: "MIRA_TOOL_SERVICE_DUPLICATE", status: 503 }));
        seen.add(row.tool);
        continue; // UI-only browser window action is never a model capability.
      }
      const server = CONFIGURED_NAMES.get(row.tool);
      if (!server) return unavailable(Object.assign(new Error("MIRA_TOOL_SERVICE_NAMESPACE"), { code: "MIRA_TOOL_SERVICE_NAMESPACE", status: 503 }));
      if (seen.has(row.tool)) return unavailable(Object.assign(new Error("MIRA_TOOL_SERVICE_DUPLICATE"), { code: "MIRA_TOOL_SERVICE_DUPLICATE", status: 503 }));
      seen.add(row.tool);
      native.push(publicNativeRow(row));
    }
    // A malformed/missing required registration is unavailable, never a
    // healthy empty array.
    for (const name of CONFIGURED_NAMES.keys()) if (!seen.has(name)) {
      return unavailable(Object.assign(new Error("MIRA_TOOL_SERVICE_MISSING"), { code: "MIRA_TOOL_SERVICE_MISSING", status: 503 }));
    }
    return Object.freeze({ nativeState: "ready", native: Object.freeze(native), managed: managedDefinitions, errorCode: null, diagnostic: null });
  }

  // T13 listNative: the ready-state native rows only; the safe 503 otherwise.
  async function listNative(signal) {
    const inventory = await readInventory(signal);
    if (inventory.nativeState !== "ready") throw inventory.diagnostic ?? fail("MIRA_TOOL_SERVICE_UNAVAILABLE", 503);
    return inventory.native;
  }

  // T08 capture: classify the supplied body.tools for this fresh admission.
  async function capture({ tools, signal, conversationId, access, seam, localParent }) {
    signal?.throwIfAborted?.();
    // R04-I: absent means none advertised; a present non-array is invalid.
    const supplied = tools === undefined ? [] : tools;
    if (!Array.isArray(supplied)) throw fail("MIRA_TOOL_INVENTORY_INVALID", 400);
    boundedEnvelope(supplied, "MIRA_TOOL_INVENTORY_ENVELOPE");
    if (!depthBounded(supplied)) throw fail("MIRA_TOOL_INVENTORY_ENVELOPE", 400);
    const inventory = await readInventory(signal);
    const admitted=new Map();
    let connections;
    const managedByName = new Map(managedDefinitions.map((def) => [def.name, def]));
    const nativeByName = new Map(inventory.native.map((row) => [row.tool, row]));
    const definitions = [];
    const seen = new Set();
    for (const item of supplied) {
      const spec = suppliedSpec(item);
      if (!spec || utf8(spec.name) > LIMITS.maxNameBytes) throw fail("MIRA_TOOL_INVENTORY_INVALID", 400);
      const { name, description, parameters } = spec;
      if (seen.has(name)) throw fail("MIRA_TOOL_INVENTORY_DUPLICATE", 409);
      seen.add(name);
      if (name === "web_browser_control") throw fail("MIRA_TOOL_INVENTORY_RESERVED", 409);
      if (managedNames.has(name)) {
        // Eligible known managed name: the server's public parameter schema
        // must match exactly; the canonical owner record is used.
        if (!isDeepStrictEqual(parameters, managedByName.get(name).parameters)) throw fail("MIRA_TOOL_INVENTORY_SCHEMA_MISMATCH", 409);
        definitions.push(managedByName.get(name));
      } else if (CONFIGURED_NAMES.has(name)) {
        // Reserved native/service name: unavailable discovery rejects 503;
        // ready discovery requires the exact public schema.
        if (inventory.nativeState !== "ready") throw fail("MIRA_TOOL_SERVICE_UNAVAILABLE", 503);
        const row = nativeByName.get(name);
        if (!isDeepStrictEqual(parameters, row.definition.function.parameters)) throw fail("MIRA_TOOL_INVENTORY_SCHEMA_MISMATCH", 409);
        definitions.push(Object.freeze({
          name: row.tool, title: row.display_name, description: row.definition.function.description,
          parameters: row.definition.function.parameters, class: LLAMA_CLASS,
        }));
      } else if (owners.connections?.reserved(name)) {
        connections??=owners.connections.bindings();
        const matches=connections.filter(row=>row.definition.name===name);
        if(matches.length!==1)throw fail("MIRA_TOOL_INVENTORY_RESERVED",409);
        const def=normalizeOwnerDefinition(matches[0].definition,MANAGED_CLASS);
        if(!isDeepStrictEqual(parameters,def.parameters) || description!==def.description)
          throw fail("MIRA_TOOL_INVENTORY_SCHEMA_MISMATCH",409);
        admitted.set(name,externalOwner(matches[0]));
        definitions.push(def);
      } else if (owners.reserved(name)) {
        // Known-but-disabled intrinsic: reject, never external.
        throw fail("MIRA_TOOL_INVENTORY_RESERVED", 409);
      } else {
        definitions.push(Object.freeze({
          name, title: name, description, parameters: deepFreeze(plainCopy(parameters)), class: EXTERNAL_CLASS,
        }));
      }
    }
    // An explicit seam has a narrower filesystem surface. Never combine it
    // with ordinary host writes or commands; no implicit grant from the UI.
    let codingScope;
    // Never let an older client omit the workspace tools to regain raw host access.
    const isHost=item=>item.name.startsWith("host_");
    const isScoped=item=>isHost(item) || item.name===owners.helper?.name || Boolean(owners.scope?.names.includes(item.name));
    const hasHost=definitions.some(isHost);
    let linked=false;
    if(owners.scope && conversationId && definitions.some(isScoped)){
      try { linked=await owners.scope.isLinked(conversationId); }
      catch(error){
        if(error?.code!=="MIRA_CODESEAM_INVALID")throw error;
        // Unreadable membership: chat continues without Host or workspace tools.
        for(let at=definitions.length-1;at>=0;at--) if(isScoped(definitions[at]))definitions.splice(at,1);
      }
      if(linked && hasHost)throw fail("MIRA_TOOL_INVENTORY_RESERVED",409);
    }
    if(owners.scope && definitions.some(item=>owners.scope.names.includes(item.name))){
      if(!conversationId || access?.conversationId!==conversationId || hasHost)throw fail("MIRA_TOOL_INVENTORY_RESERVED",409);
      codingScope=await owners.scope.capture(conversationId,access.mode);
      if(!codingScope || codingScope.workspaceId!==seam?.workspaceId || codingScope.revision!==seam?.revision)throw fail("MIRA_TOOL_INVENTORY_RESERVED",409);
      // A client may narrow the captured turn, never supply a worker identity.
      if(localParent || seam.coordinatorOnly===true) codingScope=Object.freeze({...codingScope,worker:null});
      if(!codingScope.worker){
        const at=definitions.findIndex(item=>item.name==="seam_delegate");
        if(at>=0)definitions.splice(at,1);
      }
    }
    const helper = owners.helper;
    let localHelper;
    if (helper) {
      const at = definitions.findIndex(item=>item.name===helper.name);
      if (at >= 0) {
        if (!linked && !seam && !codingScope && !localParent && conversationId && access?.conversationId===conversationId)
          localHelper = helper.capture();
        if (!localHelper) definitions.splice(at,1);
      }
    }
    // Only stable target facts belong in the inventory: changing counters
    // must not invalidate a bound Pi session after every delegation.
    const workerIdentity=localHelper ?? codingScope?.worker;
    const readers=codingScope ? ["seam_read"] : ["host_read","search_project_sources"];
    const helperReads=Object.freeze(readers.filter(name=>definitions.some(d=>d.name===name)));
    const workerIndex=definitions.findIndex(d=>d.name==="seam_delegate" || d.name==="mira_local_worker");
    if(workerIdentity && workerIndex>=0 && helper?.describe){
      const def=definitions[workerIndex], facts=helper.describe(workerIdentity);
      if(!facts) {
        definitions.splice(workerIndex,1); localHelper=null;
        if(codingScope)codingScope=Object.freeze({...codingScope,worker:null});
      }
      else definitions[workerIndex]=Object.freeze({...def,description:def.description+" "+JSON.stringify({
        ...facts,setting:"Local Model Assistance",scope:codingScope?"CodeSeam":"Chats",sourceReaders:helperReads
      })});
    }
    // T09: ordered records {name,description,parameters,class}; the digest is
    // ephemeral binding metadata, never browser-authoritative.
    const deferred = owners.connections && planDiscovery(definitions,admitted);
    const digest = sha256(canonicalizeRfc8785(definitions.map((def) => ({
      class: def.class, description: def.description, name: def.name, parameters: def.parameters,
    }))));
    return Object.freeze({ digest, definitions: Object.freeze(definitions), ...(deferred?{deferred}:{}), ...(codingScope?{codingScope}:{}), ...(localHelper?{localHelper}:{}),...(localHelper || codingScope?.worker ? {helperReads}:{}),
      ...(admitted.size?{connectionOwner:name=>admitted.get(name)}:{}) });
  }

  // T13 claim-integrity residual: run the actual public Pi validator on a
  // clone of each complete ordinary argument object before the group is
  // published; a changed/coerced result or validation failure is malformed.
  function validateGroupArguments(definitions, calls) {
    const byName = new Map(definitions.map((def) => [def.name, def]));
    for (const call of calls) {
      const def = byName.get(call?.name);
      if (!def || typeof call?.id !== "string" || !call.id) throw fail("MIRA_TOOL_GROUP_ARGUMENTS", 400);
      const toolCall = { type: "toolCall", id: call.id, name: def.name, arguments: JSON.parse(JSON.stringify(call.arguments)) };
      let validated;
      try {
        validated = validateToolArguments({ name: def.name, description: def.description, parameters: def.parameters }, toolCall);
      } catch {
        throw fail("MIRA_TOOL_GROUP_ARGUMENTS", 400);
      }
      if (!isDeepStrictEqual(validated, call.arguments)) throw fail("MIRA_TOOL_GROUP_ARGUMENTS_COERCED", 400);
    }
    return undefined;
  }

  return Object.freeze({
    listManaged: () => managedDefinitions,
    readInventory,
    listNative,
    capture,
    validateGroupArguments,
  });
}
