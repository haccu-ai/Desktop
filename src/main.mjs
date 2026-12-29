import { resolveWindowsUiSupervisor } from "./shims/windows-ui-supervisor.mjs";
import { assertSearchBrowserSettled } from "./shims/search-browser-process.mjs";
import { resolve, dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { windowsHelper } from "./shims/windows-helpers.mjs";
import { fileURLToPath } from "node:url";
import { resolvePiStoreAdmission } from "./runtime/pi-store-admission.mjs";
import { createModelLibrary, prepareLibraryDirectory } from "./plugins/local-runtime/model-library.mjs";
import { createWindowsInputPicker } from "./shims/windows-input-picker.mjs";
import { localInference } from "./shims/local-inference.mjs";
import { AppProcess } from "./shims/app-process.mjs";
import { RouterClient } from "./plugins/local-runtime/router-client.mjs";
import { UiHost } from "./shims/ui-host.mjs";
import { createAppShell } from "./shims/app-shell.mjs";
import { loadManagedMcpSdk } from "./shims/dist-service-manifest.mjs";
import { resolveVendorArtifacts } from "./shims/dist-artifacts.mjs";
import { resolveMediaToolArtifact } from "./shims/dist-media-tool.mjs";
import { installCanonicalPiResolution } from "./shims/pi-payload-loader.mjs";
import { createCycleABrowseService } from "./plugins/local-runtime/browse-service.mjs";
import { preflightSelectionState, publishStartupPreset } from "./plugins/local-runtime/selection-journal.mjs";
import { createModelPathAliases } from "./plugins/local-runtime/model-path-aliases.mjs";
import { createContextCapacity } from "./plugins/local-runtime/context-capacity.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
let installedPi; // same-process canonical Pi payload identity installed by this module
const numericPort = (name, fallback) => { const value = Number(process.env[name] || fallback); if (!Number.isInteger(value) || value < 0 || value > 65535) throw new Error(`${name}_INVALID`); return value; };
const orderInvalid = (code = "MIRA_COMPOSITION_ORDER_INVALID") => { const error = new Error(code); error.code = code; throw error; };
const notBound = () => orderInvalid("MIRA_COMPOSITION_NOT_BOUND");

async function awaitRouterHealth({ app, router, abortSignal }) {
  const deadline = Date.now() + 15_000; let healthError;
  while (Date.now() < deadline) {
    if (abortSignal?.aborted) throw new Error("PHASE2_START_ABORTED");
    if (app.launchError) throw app.launchError;
    if (app.dead) throw new Error("MIRA_SUPERVISOR_EXITED");
    try { await router.request("/health"); await router.props(); await router.models(); healthError = undefined; break; }
    catch (error) { healthError = error; await new Promise((done) => setTimeout(done, 100)); }
  }
  if (healthError) throw healthError;
}

export async function startPhase2({ repoRoot = root, dataRoot = resolve(root, "runtime/phase2"), uiPort = numericPort("MIRA_UI_PORT", 0), llamaPort = numericPort("MIRA_LLAMA_PORT", 0), binary, openDuringModelRestore = false, desktopLauncher = false, interactiveGraphics = true, onStartupStage, onDesktopExit, abortSignal: callerAbortSignal } = {}) {
  for (const [name, port] of [["MIRA_UI_PORT", uiPort], ["MIRA_LLAMA_PORT", llamaPort]]) if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`${name}_INVALID`);
  // R01-A — an ordinary startup (direct CLI or in-process) always reaches the
  // composition with a real root-owned AbortSignal; an explicit caller signal
  // keeps precedence. Startup/lifecycle plumbing only; no second lifecycle owner.
  const abortSignal = callerAbortSignal ?? new AbortController().signal;
  const verified = await resolveVendorArtifacts({ repoRoot, signal: abortSignal });
  const { llama: canonicalBinary, supervisor: canonicalSupervisor } = verified.paths;
  if (binary && resolve(binary) !== canonicalBinary) throw new Error("PHASE2_BINARY_INVALID");
  const llamaRows = verified.llama.manifest.files.filter((row) => row?.path === "bin/llama-server");
  if (llamaRows.length !== 1 || !/^[a-f0-9]{64}$/.test(llamaRows[0].sha256)) throw new Error("VENDOR_ARTIFACT_INTEGRITY_INVALID");
  const llamaArtifact = Object.freeze({ path: canonicalBinary, sha256: llamaRows[0].sha256 });
  const ffmpegArtifact = await resolveMediaToolArtifact(repoRoot);
  let hostCommandCapabilities;
  // X07a — one fixed root adapter before AppProcess exists; every method is an
  // explicit delegate throwing MIRA_COMPOSITION_NOT_BOUND until the real Host
  // Shield capabilities are assigned exactly once after composition builds.
  const hostCommandAdapter = Object.freeze({
    consumeLaunch(ticket) { if (!hostCommandCapabilities) notBound(); return hostCommandCapabilities.consumeLaunch(ticket); },
    observeBwrapCommand(input) { if (!hostCommandCapabilities) notBound(); return hostCommandCapabilities.observeBwrapCommand(input); },
    bwrapLifetimeLayout(fds) { if (!hostCommandCapabilities) notBound(); return hostCommandCapabilities.bwrapLifetimeLayout(fds); },
  });
  const app = new AppProcess({ dataRoot, llamaPort, binary: canonicalBinary, supervisor: canonicalSupervisor, llamaArtifact, ffmpegArtifact, repoRoot, initializeModelPreset: false, hostCommandCapabilities: hostCommandAdapter });
  let shellStateFailure;
  let pi, host, local, aliases, composition, abort, cleanupDebt, unexpectedRetirePromise, cleanupPromise, appShell;
  const cleanup = () => cleanupPromise ??= (async () => {
    // X01 — synchronously mark composition and local retiring before any
    // await; the single cached native retirement promise enters this batch.
    local?.beginRetire();
    const readerDrain = composition?.beginRetire();
    // Let the existing Web owner join its browser job before the native MCP
    // parent is retired. A failed RPC is not settlement evidence: the native
    // stop and persistent browser markers below still decide physical cleanup.
    try { await composition?.closeSearchBrowser?.(); } catch { /* checked physically below */ }
    await readerDrain; // Keep the native Documents reader alive until its response settles.
    const nativeRetirement = app.quiesceStartupFailure();
    const settled = await Promise.allSettled([
      nativeRetirement,
      Promise.resolve().then(() => composition?.quiesce()),
      Promise.resolve().then(() => unexpectedRetirePromise || pi?.retire()),
      Promise.resolve().then(() => host?.close()),
      Promise.resolve().then(() => app.quiesceCycleAChildren()),
      // X03 — appShell.quiesce joins the independent metadata cleanup batch;
      // it never awaits its own requestStop promise.
      Promise.resolve().then(() => appShell?.quiesce()),
    ]);
    const failures = [];
    const owners = ["native", "composition", "pi", "host", "helpers", "window"];
    const recordFailure = (owner, error) => {
      if (desktopLauncher) console.error("MIRA_RETIRE_FAILURE owner=" + owner);
      failures.push(error);
    };
    settled.forEach((result, index) => {
      if (result.status === "rejected") recordFailure(owners[index], result.reason);
    });
    if (cleanupDebt) failures.push(new Error(cleanupDebt));
    let nativeClean = false;
    try { nativeClean = await nativeRetirement; } catch { /* already retained above */ }
    // R22 U6 — the AppProcess incarnation authority is still retained here:
    // the current replay epoch is removed only when the projects owner
    // quiesced and the native stop was physically clean. A replay-cleanup
    // failure is retained debt that blocks the clean final release.
    let replayClean = true;
    if (nativeClean && composition && (composition.status().quiescence?.projectsRag ?? false)) {
      try { await composition.services.projectsRag.cleanupCurrentReplayEpoch({ nativeClean: true }); }
      catch (error) { recordFailure("replay", error); replayClean = false; }
    }
    try { await assertSearchBrowserSettled(app.dataRoot, { final: true }); } catch (error) { recordFailure("search", error); }
    let aliasesClean = !aliases;
    if (failures.length === 0 && nativeClean && aliases) {
      try { await (local ? local.releaseAliases() : aliases.dispose()); aliasesClean = true; } catch (error) { recordFailure("aliases", error); }
    }
    try { await app.releaseIncarnation({ desktopLauncher, clean: failures.length === 0 && nativeClean && aliasesClean && replayClean }); }
    catch (error) {
      recordFailure("incarnation", error);
      if (desktopLauncher) {
        try { await app.unrefFailedDesktopLease(); }
        catch { failures.push(new Error("MIRA_DESKTOP_LEASE_RETAINED")); }
      }
    }
    if (failures.length) throw failures.length === 1 ? failures[0] : new AggregateError(failures, "MIRA_PHASE4_CLEANUP_FAILED");
  })();
  try {
    let starting = true;
    const checkAbort = () => { if (abortSignal?.aborted) throw new Error("PHASE2_START_ABORTED"); };
    abort = () => { if (starting) { local?.beginRetire(); composition?.beginRetire(); app.cancel(); } };
    abortSignal?.addEventListener("abort", abort, { once: true });
    checkAbort();
    onStartupStage?.("ownership");
    await app.acquire();
    // X10 — the single incarnation identity is generated immediately after
    // acquisition so every owner and the private MCP file share it.
    const incarnationId = randomUUID();
    // F0-15 — fully quiescent before-tree snapshot, durable PREPARED seal and
    // (when this incarnation runs the new runtime) the NEW_RUNTIME_MAY_HAVE_
    // WRITTEN transition all happen here, under the live incarnation lease,
    // before the canonical Pi resolution is installed and before any new
    // Pi ModelRuntime/AuthStorage/SettingsManager/credential/session
    // writer can run.
    onStartupStage?.("pi-store");
    const piAdmission = await resolvePiStoreAdmission({ dataRoot, verifiedPi: verified.pi, app, signal: abortSignal });
    try {
      installCanonicalPiResolution({ repoRoot, verifiedPi: piAdmission.selected, includeTests: false });
    } catch (error) {
      // A same-process predecessor incarnation installed the canonical Pi
      // resolution (module-level singleton). The loader fails closed on any
      // identity mismatch; a temp-repo re-incident sharing the same selected
      // payload differs only in repo root, and the installed hook stays the
      // authoritative redirect. Any other mismatch rethrows fail-closed.
      if (error?.message !== "VENDOR_PI_RESOLUTION_CONFLICT" || !installedPi
        || installedPi.artifactId !== piAdmission.selected.artifactId || installedPi.payloadRoot !== piAdmission.selected.root) throw error;
    }
    installedPi ??= { artifactId: piAdmission.selected.artifactId, payloadRoot: piAdmission.selected.root };
    const { PiRuntimeOwner } = await import("./runtime/pi-runtime.mjs");
    const { createLocalRuntimeIncarnation } = await import("./plugins/local-runtime/index.mjs");
    const { createPhase4Composition } = await import("./runtime/phase4-composition.mjs");
    // Reject ambiguous recovery before creating or reconciling any model aliases.
    onStartupStage?.("model-settings");
    await preflightSelectionState({ dataRoot: app.dataRoot, signal: abortSignal, guardOnly: true });
    checkAbort();
    // H-R13 — the alias control root must exist when the composition
    // validates control roots, so the alias owner initializes now.
    let library;
    aliases = createModelPathAliases({ vendorProjector: (file, signal) => library?.projector(file, signal), uid: process.getuid(), directoryIdentityDigest: app.legacyDigest });
    await aliases.initialize();
    checkAbort();
    const windowsHost = process.env.MIRA_WINDOWS_BROWSER_HOST;
    const loadWindowsHostScript = windowsHost ? (name) => Promise.all([
      resolveWindowsUiSupervisor({ repoRoot, hostRoot: windowsHost }),
      windowsHelper(repoRoot,name),
    ]) : undefined;
    const loadWindowsDialog = loadWindowsHostScript && (() => loadWindowsHostScript("dialog"));
    composition = createPhase4Composition({ repoRoot, dataRoot, app, artifacts: verified, incarnationId, signal: abortSignal, llamaArtifact, ffmpegArtifact,
      loadWindowsShare: loadWindowsHostScript && (kind => loadWindowsHostScript(kind === "share-list" ? "share-list" : "share")),
      loadWindowsDialog, loadWindowsUrlHost: loadWindowsHostScript && (kind => loadWindowsHostScript(kind === "mail" || kind === "login-return" ? kind : "desktop")),
      loadWindowsImportDesktop: loadWindowsHostScript && (() => loadWindowsHostScript("imports")) });
    if (hostCommandCapabilities) orderInvalid();
    const commandCapabilities = composition.services.hostShield.commandCapabilities;
    if (!commandCapabilities?.consumeLaunch || !commandCapabilities?.observeBwrapCommand || !commandCapabilities?.bwrapLifetimeLayout) orderInvalid();
    hostCommandCapabilities = commandCapabilities;
    onStartupStage?.("restore");
    await composition.prepare();
    checkAbort();
    // prepare() may apply a pending backup. Only the post-restore snapshot is authoritative.
    const selectionStartup = await preflightSelectionState({ dataRoot: app.dataRoot, signal: abortSignal });
    await publishStartupPreset({ dataRoot: app.dataRoot, expectedSnapshot: selectionStartup, signal: abortSignal });
    checkAbort();
    onStartupStage?.("llama");
    const internal = await app.spawnAcquired(); const router = new RouterClient(internal, () => prepareLibraryDirectory(app.dataRoot));
    onStartupStage?.("llama-health");
    await awaitRouterHealth({ app, router, abortSignal });
    const {runFacts, runFit, ram, runModelPicker, syncFolder} = await localInference({app, signal:abortSignal, loadWindowsDialog});
    const payloadPid = () => app.payloadPid, revision = () => host?.revision;
    const capacity = createContextCapacity({ runFacts, runFit, ram, resolveProjector: aliases.resolveProjector, payloadPid, helperCwd: dirname(app.binary) });
    library = createModelLibrary({ dataRoot:app.dataRoot, router, capacity, runFacts, ram, syncFolder, pickDirectory:runModelPicker });
    if (syncFolder) await library.refresh();
    const cycleA = createCycleABrowseService({ deferUnremembered:desktopLauncher, selectionStartup, dataRoot: app.dataRoot, runFacts, runZenity: runModelPicker, payloadPid, incarnationId, revision, capacity, onFinal: (evidence) => local.selection.issueLease(evidence), findRemembered: async id => await local.selection.rememberedModels.find(id) ?? library.find(id), planProfiles: (input) => local.selection.planProfiles(input) });
    const backgroundRestore = openDuringModelRestore && selectionStartup.decision.decision === "COMMITTED" &&
      selectionStartup.journalSnapshot.kind === "absent";
    const warmStartup = windowsHost && backgroundRestore ? (target, signal) => app.warmWindowsModel(target, signal) : undefined;
    local = createLocalRuntimeIncarnation({ warmStartup, library, router, port: internal.port, bearer: internal.bearer, cycleA, capacity, dataRoot: app.dataRoot, artifacts: verified, runFacts, runFit, payloadPid, uid: process.getuid(), directoryIdentityDigest: app.legacyDigest, incarnationId, revision, getPi: () => pi, startup: selectionStartup, aliases, llamaArtifact, startAuxiliary: (spec, signal) => app.startAuxiliary(spec, signal), retirementSignal: app.signalController.signal, assertIncarnation: () => { if (!app.acquired || app.phase !== "ACTIVE") throw new Error("MIRA_AUXILIARY_UNAVAILABLE"); } });
    checkAbort();
    // X01 — main codes to the final E08 owner interface: Pi start invokes the
    // composition provider factory; bindRuntime captures the instances first.
    pi = new PiRuntimeOwner({ dataRoot: app.dataRoot, repoRoot, localRuntime: local, signal: internal.signal, createProviderService: composition.providerFactory });
    composition.bindRuntime({ pi, local, router });
    onStartupStage?.("pi");
    await pi.start();
    checkAbort();
    onStartupStage?.("services");
    await composition.initializeOwners();
    checkAbort();
    // Only a desktop shell opened during restore can answer the startup chooser.
    const recovery = local.selection.recoverStartup(backgroundRestore && desktopLauncher && interactiveGraphics ? cycleA.waitForStartupChoice : undefined);
    if (backgroundRestore) {
      // The selection owner holds target admission until its final ready transition.
      recovery.catch(error => {
        if (!cleanupPromise) local.selection.failStartupRecovery(error);
      });
    } else await recovery;
    checkAbort();
    await composition.activate();
    checkAbort();
    const state = () => { const contribution = local.contribution(); const ready = !cleanupPromise && !app.dead && pi.ready === true && contribution.value.ready === true; return { status: ready ? "ok" : "blocked", phase: "phase4", incarnationId, uiAssetRevision: host?.revision, ...(!app.dead ? {} : { failure: "LLAMA_CHILD_EXITED" }), ...(cleanupDebt || shellStateFailure ? { cleanupDebt: cleanupDebt || shellStateFailure } : {}), pi: { ready: Boolean(pi.ready), modelRuntimeScope: "incarnation-singleton", controlledProviderRegistrations: pi.controlledProviderRegistrations }, llama: { ready: !app.dead, router: true }, browserContributions: [contribution], model: local.selection.modelState(), blocked: !ready }; }; // R01-E — health no longer projects a selected-target store.
    // X03 — the root constructs appShell exactly once after app.acquire and
    // initializes its retained window state before the UI listen.
    // Window metadata uncertainty blocks geometry writes until restart, not
    // process retirement. The joined stop still owns every cleanup failure.
    appShell = createAppShell({ dataRoot: app.dataRoot, requestStop: () => {
      // Only after the exit acknowledgement. Presentation cannot veto cleanup.
      try { onDesktopExit?.(incarnationId); } catch { /* launcher retains the ordinary shutdown path */ }
      return cleanup();
    }, reportFailure: () => {
      if (desktopLauncher) shellStateFailure = "APP_SHELL_STATE_FAILURE";
      else cleanupDebt ??= "APP_SHELL_STATE_FAILURE";
    } });
    onStartupStage?.("app-shell");
    await appShell.initialize();
    // E07/X02/X03 seams — UiHost receives the composition handle, the Host
    // Shield UI action runner, the app shell, the managed MCP SDK and the
    // retirement signal for the E10 route bindings.
    host = new UiHost({ repoRoot, port: uiPort, router, contribution: local.contribution, status: state, local, composition, actions: composition.actions, shell: appShell, mcpSdk: loadManagedMcpSdk(verified.documents), retirementSignal: app.signalController.signal, verifiedLlama: verified.llama });
    app.onExit = () => { local.markBlocked(); composition.beginRetire(); unexpectedRetirePromise ??= pi.retire().catch(() => { cleanupDebt = "PI_RETIRE_FAILED"; }); };
    onStartupStage?.("listen");
    await host.listen();
    checkAbort();
    starting = false;
    abortSignal?.removeEventListener("abort", abort);
    const pickInput = loadWindowsDialog && createWindowsInputPicker({ appProcess: app, loadWindowsDialog });
    return { app, pickInput, router, local, pi, host, uiPort: host.port, llamaPort: internal.port, stop: cleanup, services: composition.services, appShell };
  } catch (error) {
    abortSignal?.removeEventListener("abort", abort);
    try { await cleanup(); } catch (cleanupError) { error.cleanupErrors = cleanupError.errors || [cleanupError]; }
    throw error;
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // R01-A — the ordinary direct CLI entry owns its startup signal at the root,
  // so no-argument startup satisfies the same composition contract as callers.
  const rootAbort = new AbortController();
  // Browser-owned chats/settings are origin-bound. Keep ordinary app launches
  // on one address; the in-process API and explicit MIRA_UI_PORT=0 remain
  // available for isolated instances. Never silently relocate on a busy port.
  startPhase2({ abortSignal: rootAbort.signal, uiPort: numericPort("MIRA_UI_PORT", 8181),
    ...(process.env.MIRA_DATA_ROOT ? { dataRoot: resolve(process.env.MIRA_DATA_ROOT) } : {})
  }).then(({ uiPort }) => { console.log(JSON.stringify({ event: "MIRA_READY", uiUrl: `http://127.0.0.1:${uiPort}` })); }).catch((error) => { console.error(error.stack || error); process.exitCode = 1; });
}
