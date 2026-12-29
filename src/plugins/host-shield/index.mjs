import {workspaceRootKey} from "./workspace-files.mjs";
import { join } from "node:path";
import { createHostEffects } from "./effects.mjs";
import { createAccessOwner } from "./access-state.mjs";
import { createLocationRegistry } from "./location-registry.mjs";
import { createCurrentPolicy, lexicalLocationRequest } from "./location-policy.mjs";
import { readMountSnapshot } from "./location-mounts.mjs";
import { createCommandCapabilities } from "./command-operation.mjs";
import { bwrapLifetimeLayout } from "./bwrap-status.mjs";
import { observeBwrapCommand } from "./command-lifetime.mjs";
import { hostToolDefinitions } from "./tool-schema.mjs";
import { createHostExecutor, createWorkspaceEditor, createWorkspaceExecutor } from "./host-execution.mjs";
import { verifyHostCommandPrerequisite } from "../../shims/os-prerequisites.mjs";
export { createHostShieldBackup } from "./backup.mjs";

// F-01 — the complete passive Foundation 6 contract declaration.
export const descriptor = Object.freeze({
  product_contract_refs: ["Product/UI Contract §4 Host Shield", "PA-HOST"],
  provides_capabilities: ["host-location-policy", "host-effects", "backup-part"],
  requires_capabilities: ["signed operation access", "user-approved host location selection", "import-recovery-status"],
  required_pi_api: ["Pi controlled first-party host tool contribution"],
  required_vendor_refs: ["Pi 1.11.0@968e93846beaa5c881d32ed95dd8b7be072e323f"],
  allowed_mira_shims: ["S-UI-HOST/1", "S-DIST/1"],
  owned_side_effect_families: ["host-location-registry", "host-command"],
  durable_state_owner: "host-shield is the single explicit host consent, location and effect policy owner",
  durable_namespaces: ["host-shield/locations.json"],
  instance_scope: "HYBRID",
  cardinality_key: "MIRA_USER_DATA_ROOT_INCARNATION",
  session_binding_mode: "one incarnation registry/permit owner plus operation-scoped access",
  pi_providers_registered: [],
  pi_tools_registered: ["host_list", "host_read", "host_write", "host_run"],
  pi_hooks_registered: [],
  browser_surface_contributions: ["existing host permit and location affordances"],
  startup: "initialize location registry and verified current policy before admitting effects",
  failure_degraded_behavior: "missing/denied consent fails closed, no unrestricted OS bypass",
  shutdown_cleanup: "retire access, registry, command capabilities and join physical host effects",
  migration_version_law: "unchanged accepted host location, authorization and effect records",
  security_trust_class: "controlled-first-party privileged host effects only with scoped explicit permit",
  plugin_id: "host-shield",
  plugin_contract_version: "1.0.0-p4-host",
});
const err = (code, status = 403) => Object.assign(new Error(code), { code, status });

export function createHostShield({ dataRoot, incarnation, assertIncarnation = () => {}, retirementSignal,
  assertUiAction = () => {}, controlRoots = [], resolveHostRun, workspace, bindWorkspace, chooseDirectory, reconcileFolders, runHostCommand,
  verifyCommandPrerequisite = verifyHostCommandPrerequisite } = {}) {
  if (
    typeof dataRoot !== "string" ||
    !dataRoot ||
    typeof resolveHostRun !== "function" ||
    typeof runHostCommand !== "function" ||
    typeof verifyCommandPrerequisite !== "function"
  )
    throw err("HOST_CONSTRUCTION_INVALID", 500);
  let access, registry;
  const effects = createHostEffects({
    assertIncarnation,
    retirementSignal,
    readAccess: (id) => access?.get(id),
    readRegistryState: () => registry?.snapshot(),
  });
  access = createAccessOwner({
    assertIncarnation,
    assertUiAction,
    cancelEffects: effects.cancelWhere,
    joinEffects: effects.join,
  });
  registry = createLocationRegistry({
    reconcileFolders,
    file: join(dataRoot, "host-shield", "locations.json"),
    controlRoots,
    assertIncarnation,
    retirementSignal,
    cancelEffects: effects.cancelWhere,
    joinEffects: effects.join,
  });
  const commandOwner = createCommandCapabilities({
    assertIncarnation,
    observeBwrapCommand,
    bwrapLifetimeLayout,
  });
  // The mint/retire controls remain inside the Host owner.  AppProcess receives
  // only the already-authorized one-way consumption/observation capability.
  const commandCapabilities = Object.freeze({
    consumeLaunch: commandOwner.consumeLaunch.bind(commandOwner),
    observeBwrapCommand: commandOwner.observeBwrapCommand,
    bwrapLifetimeLayout: commandOwner.bwrapLifetimeLayout,
  });
  let initialized;
  async function initialize() {
    if (!initialized)
      initialized = (async () => {
        await registry.initialize();
        await registry.refresh({});
        return Object.freeze({});
      })().catch(error => {
        if (reconcileFolders && registry.snapshot().available) initialized = undefined;
        throw error;
      });
    return initialized;
  }
  async function policyFor(conversationId) {
    const state = registry.snapshot();
    return createCurrentPolicy({
      registry: state.registry,
      mounts: await readMountSnapshot(),
      controlRoots,
      mode: access.get(conversationId).mode,
    });
  }
  function getAccess(subject) {
    return access.get(subject?.conversationId ?? subject);
  }
  async function setAccess(actionRef, subject) {
    return access.set(actionRef, subject);
  }
  async function setAllAccess(actionRef, subject) {
    return access.setAll(actionRef, subject);
  }
  function captureConversationAccess(actionRef, subject) {
    return access.capture(actionRef, subject);
  }
  async function locations(actionRef, subject) {
    const signal = assertUiAction(actionRef, "locations_read", subject);
    await initialize();
    return registry.refresh({ signal });
  }
  async function mutateLocations(actionRef, subject) {
    const signal = assertUiAction(actionRef, "locations_mutate", subject);
    await initialize();
    // R06-F/H: pick and include_path consume their purpose-specific trusted
    // registry methods under the held action; the remaining existing mutation
    // actions continue through the existing registry.mutate surface.
    if (subject.action === "pick")
      return registry.pickIncluded({ chooseDirectory, signal, expectedRevision: subject.expectedRevision });
    if (subject.action === "include_path")
      return registry.includePath({ path: subject.path, signal, expectedRevision: subject.expectedRevision });
    return registry.mutate(subject, { signal });
  }
  // R06-G (H-R9): a presentation-only lexical query.  It inspects the current
  // registry snapshot once, refuses while the registry is mutating or any
  // managed Host effect is active, and then performs exactly one lexical
  // decision.  No policyFor, no mounts, no realpath/lstat, no chooser and no
  // effect acquisition: a decision grants nothing.
  async function locationDecision({ path, filePath, signal } = {}) {
    const file = filePath !== undefined;
    if (
      typeof (file ? filePath : path) !== "string" ||
      (file && path !== undefined) ||
      !(signal instanceof AbortSignal)
    )
      throw err("HOST_INPUT_INVALID", 400);
    assertIncarnation();
    await initialize();
    signal.throwIfAborted();
    const state = registry.snapshot();
    if (!state.available || state.blocked || state.mutating || effects.hasActive())
      throw err("HOST_OPERATION_BUSY", 409);
    return lexicalLocationRequest(state.registry, file ? filePath : path, { file });
  }
  bindWorkspace?.(createWorkspaceExecutor({initialize, resolveHostRun, readAccess: id=>access.get(id),
    policyFor, effects, workspace, dataRoot, commandOwner, runHostCommand, verifyCommandPrerequisite}),Object.freeze({
    workspaceKey:id=>workspaceRootKey(id,registry.identity(id)),
    editor:createWorkspaceEditor({registerEditor:access.registerEditor,initialize,assertUiAction,workspace,effects,policyFor,readAccess:id=>access.get(id)}),
  }));
  const execute = createHostExecutor({
    initialize,
    resolveHostRun,
    readAccess: (conversationId) => access.get(conversationId),
    policyFor,
    effects,
    commandOwner,
    runHostCommand,
    verifyCommandPrerequisite,
  });
  function beginRetire() {
    access.beginRetire();
    registry.beginRetire();
    effects.beginRetire();
    commandOwner.beginRetire();
  }
  async function quiesce() {
    const results = await Promise.allSettled([registry.quiesce(), effects.quiesce()]);
    const failures = results
      .filter((value) => value.status === "rejected")
      .map((value) => value.reason);
    if (failures.length) throw new AggregateError(failures, "HOST_QUIESCE_INCOMPLETE");
  }
  return Object.freeze({
    initialize,
    toolDefinitions: hostToolDefinitions,
    getAccess,
    setAccess,
    setAllAccess,
    captureConversationAccess,
    locations,
    mutateLocations,
    locationDecision,
    execute,
    commandCapabilities,
    beginRetire,
    quiesce,
  });
}
