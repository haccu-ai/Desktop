import { qualifyGraphics } from "./vendor-environment.mjs";
import { readCheckedFile } from "../lib/checked-read.mjs";
import { lstat, open, unlink, realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createHostCommandRunner } from "./host-command-runner.mjs";
import { createLinuxDesktop } from "./app-linux-desktop.mjs";
import { closeServer, closeControlInput, onceClose, runCycleAChild,
  runWindowsNativeChild } from "./app-child-transport.mjs";
import { configureAuxiliary, launchAuxiliary } from "./app-auxiliary-launch.mjs";
import { createPrimaryMarkers, probeLegacySocket } from "./app-primary-markers.mjs";
import {
  acquireVendor,
  unrefFailedDesktopLease,
  captureLaunchEnvironment,
  canonicalVendorLaunchContext,
  directoryIdentity,
  probe,
  runCycleAModelFacts,
  runCycleBFit,
  runModelDownload,
  spawnAcquired,
} from "./app-vendor-launch.mjs";

import { pinMcpConfiguration, verifyMcpConfiguration } from "./app-mcp-identity.mjs";

export class AppProcess {
  #vendorContext = canonicalVendorLaunchContext;
  #configurationPin;
  constructor({
    dataRoot,
    llamaPort,
    binary,
    supervisor,
    llamaArtifact,
    ffmpegArtifact,
    markerOps,
    repoRoot,
    initializeModelPreset = false,
    hostCommandCapabilities,
    auxiliaryAdapter,
  } = {}) {
    this.dataRoot = resolve(dataRoot);
    this.llamaPort = llamaPort;
    this.binary = binary;
    this.supervisor = supervisor;
    this.repoRoot = repoRoot;
    this.initializeModelPreset = initializeModelPreset;
    this.markerOps = markerOps || { open, lstat, unlink, readFile: (path, encoding, info) => readCheckedFile(path, info, encoding) };
    this.signalController = new AbortController();
    this.cycleAChildren = new Set();
    this.hostCommands = hostCommandCapabilities
      ? createHostCommandRunner({
          capabilities: hostCommandCapabilities,
          parentSignal: this.signalController.signal,
        })
      : null;
    this.phase = "ACTIVE";
    this.acquired = false;
    this.spawnAttempted = false;
    this.linuxDesktop = createLinuxDesktop({
      parentSignal: this.signalController.signal,
      runCycleAChild: (command, args, options) => this.#runCycleAChild(command, args, options),
    });
    const configuredAuxiliary = configureAuxiliary({
      vendorContext: executable => this.#vendorContext(executable),
      dataRoot: this.dataRoot,
      supervisor,
      llamaArtifact,
      ffmpegArtifact,
      markerOps: this.markerOps,
      rootDigest: () => this.legacyDigest,
      launchAuxiliary: (spec, signal) => this.#launchAuxiliary(spec, signal),
      assertIncarnation: () => {
        if (!this.acquired || this.phase !== "ACTIVE")
          throw new Error("MIRA_AUXILIARY_UNAVAILABLE");
      },
      parentSignal: this.signalController.signal,
      auxiliaryAdapter,
    });
    this.auxiliaryAdapter = configuredAuxiliary.adapter;
    this.auxiliaryOwner = configuredAuxiliary.owner;
    this.primaryMarkers = createPrimaryMarkers({
      state: () => ({
        dataRoot: this.dataRoot,
        markerOps: this.markerOps,
        markerPath: this.markerPath,
        markerNonce: this.markerNonce,
        markerIdentity: this.markerIdentity,
        legacyDigest: this.legacyDigest,
        socketPath: this.socketPath,
        parentSignal: this.signalController.signal,
      }),
      markerPrepared: (path, nonce) => {
        this.markerPath = path;
        this.markerNonce = nonce;
      },
      markerInstalled: (identity) => { this.markerIdentity = identity; },
      markerCleared: () => { this.markerIdentity = undefined; },
      markerDurability: (value) => { this.markerDurablyCleared = value; },
      legacyInstalled: (path, identity) => {
        this.socketPath = path;
        this.legacyIdentity = identity;
      },
      probeLegacySocket: () => this.probeLegacySocket(),
    });
  }
  startAuxiliary(spec, signal) {
    if (!this.auxiliaryOwner) throw new Error("MIRA_AUXILIARY_UNAVAILABLE");
    return this.auxiliaryOwner.start(spec, signal);
  }
  #launchAuxiliary(spec, signal) {
    return launchAuxiliary({
      adapter: this.auxiliaryAdapter, spec, signal,
      assertIncarnation: () => {
        if (!this.acquired || this.phase !== "ACTIVE")
          throw new Error("MIRA_AUXILIARY_UNAVAILABLE");
      },
      isActive: () => this.phase === "ACTIVE", markerOpen: open,
    });
  }
  runHostCommand(ticket, options) {
    const commands = this.hostCommands;
    if (this.phase !== "ACTIVE" || this.stopping || !this.acquired || !this.lease || !commands)
      throw new Error("HOST_COMMAND_UNAVAILABLE");
    return commands.run(ticket, options);
  }
  cancel() {
    this.signalController.abort();
    this.hostCommands?.cancel();
    this.auxiliaryOwner?.beginRetire();
  }
  async quiesceCycleAChildren() {
    const records = [...this.cycleAChildren];
    this.signalController.abort();
    const outcomes = await Promise.all(records.map(async (record) => ({
      record,
      result: await Promise.race([record.closed, record.reported ?? record.closed]),
    })));
    for (const { record, result } of outcomes) {
      if (result instanceof Error && this.cycleAChildren.has(record)) throw result;
    }
    if (records.some((record) => this.cycleAChildren.has(record)))
      throw new Error("MIRA_NATIVE_DIALOG_CLEANUP_DEBT");
  }
  #runCycleAChild(command, args, options = {}) {
    return runCycleAChild({
      command, args, ...options, parentSignal: this.signalController.signal,
      registerChild: (record) => this.cycleAChildren.add(record),
      settleChild: (record) => this.cycleAChildren.delete(record),
    });
  }
  warmWindowsModel(target, signal) { return this.linuxDesktop.warmWindowsModel(target, signal); }
  #vendorJob(args, { signal } = {}) {
    return {
      repoRoot: this.repoRoot, binary: this.binary, args, signal,
      runCycleAChild: this.#runCycleAChild.bind(this), context: this.#vendorContext,
    };
  }
  runCycleAModelFacts(args, options) { return runCycleAModelFacts(this.#vendorJob(args, options)); }
  runCycleBFit(args, options) { return runCycleBFit(this.#vendorJob(args, options)); }
  runModelDownload(downloader, { url, outputPath, signal } = {}) {
    return runModelDownload({
      downloader, url, outputPath, signal,
      runCycleAChild: (command, argv, options) => this.#runCycleAChild(command, argv, options),
    });
  }
  runCycleAZenity(args) { return this.linuxDesktop.runCycleAZenity(args); }
  runLinuxDirectoryChooser(args) { return this.linuxDesktop.runLinuxDirectoryChooser(args); }
  runLinuxSaveChooser(args) { return this.linuxDesktop.runLinuxSaveChooser(args); }
  runWslPath(path, options) { return this.linuxDesktop.runWslPath(path, options); }
  runWslPathToWindows(path, o) { return this.linuxDesktop.runWslPathToWindows(path, o); }
  runLinuxOpenFile(args) { return this.linuxDesktop.runLinuxOpenFile(args); }
  runLinuxOpenUrl(args) { return this.linuxDesktop.runLinuxOpenUrl(args); }
  runLinuxRestoreFocus(args) { return this.linuxDesktop.runLinuxRestoreFocus(args); }
  shareTargets(signal) { return this.linuxDesktop.shareTargets(signal); }
  sendDocument(desktop,path,signal) { return this.linuxDesktop.sendDocument(desktop,path,signal); }
  runLinuxMail(args) { return this.linuxDesktop.runLinuxMail(args); }
  copyLinuxFile(path, signal) { return this.linuxDesktop.copyLinuxFile(path, signal); }
  runWindowsUiChild({ encodedCommand, operationId, signal, supervisor } = {}) {
    return this.#runWindowsNativeChild({
      mode: "ui", encodedCommand, operationId, signal, supervisor, timeoutMs: 600000,
    });
  }
  runWindowsDesktopChild({ encodedCommand, operationId, kind, signal, supervisor } = {}) {
    if (!["open-file", "open-url", "mail", "restore-focus", "reveal-source"].includes(kind))
      throw new Error("MIRA_NATIVE_DIALOG_INVALID");
    return this.#runWindowsNativeChild({
      mode: "desktop", encodedCommand, operationId, signal, supervisor,
      timeoutMs: kind === "mail" ? 600000 : 30000,
    });
  }
  #runWindowsNativeChild(options = {}) {
    return runWindowsNativeChild({
      ...options, supervisor: options.supervisor ?? this.supervisor, parentSignal: this.signalController.signal,
      registerChild: (record) => this.cycleAChildren.add(record),
      settleChild: (record) => this.cycleAChildren.delete(record),
      reportChildDebt: (record, cause) => {
        record.reportDebt?.(cause);
        record.debt ??= cause;
      },
    });
  }
  directoryIdentity() {
    return directoryIdentity({
      supervisor: this.supervisor, dataRoot: this.dataRoot,
      runCycleAChild: (command, args, options) => this.#runCycleAChild(command, args, options),
    });
  }
  markerExists() { return this.primaryMarkers.markerExists(); }
  markerBytes() { return this.primaryMarkers.markerBytes(); }
  syncDataRoot() { return this.primaryMarkers.syncDataRoot(); }
  createMarker() { return this.primaryMarkers.createMarker(); }
  removeLocalPartialMarker(identity) { return this.primaryMarkers.removeLocalPartialMarker(identity); }
  removeExactMarker(identity = this.markerIdentity) { return this.primaryMarkers.removeExactMarker(identity); }
  acquire() {
    return acquireVendor({
      state: () => ({
        dataRoot: this.dataRoot, acquired: this.acquired, lease: this.lease,
        auxiliaryAdapter: this.auxiliaryAdapter, llamaPort: this.llamaPort,
        parentSignal: this.signalController.signal,
      }),
      directoryIdentity: () => this.directoryIdentity(),
      markerExists: () => this.markerExists(),
      acquireLegacyGuard: () => this.acquireLegacyGuard(),
      probe,
      releaseIncarnation: (options) => this.releaseIncarnation(options),
      directoryResolved: (dataRoot, digest, leaseName, endpoint, markerPath) => {
        this.dataRoot = dataRoot;
        this.legacyDigest = digest;
        this.leaseName = leaseName;
        this.endpoint = endpoint;
        this.markerPath = markerPath;
      },
      leaseOpened: (lease) => { this.lease = lease; },
      acquisitionCompleted: async () => {
        this.#vendorContext = await qualifyGraphics(this.binary, this.#runCycleAChild.bind(this), this.signalController.signal);
        this.acquired = true;
      },
    });
  }
  legacyBytes() { return this.primaryMarkers.legacyBytes(); }
  writeLegacySentinel() { return this.primaryMarkers.writeLegacySentinel(); }
  probeLegacySocket() { return probeLegacySocket(this.socketPath, this.signalController.signal); }
  acquireLegacyGuard() { return this.primaryMarkers.acquireLegacyGuard(); }
  cleanChildVerdict() {
    return this.child?.signalCode === null && [0, 3].includes(this.child?.exitCode);
  }
  captureLaunchEnvironment() {
    if (!this.acquired || this.spawnAttempted || this.dead || this.stopping)
      throw new Error("MIRA_MCP_LAUNCH_UNAVAILABLE");
    if (!this.launchEnvironment)
      this.launchEnvironment = captureLaunchEnvironment(this.binary, this.#vendorContext);
    return this.launchEnvironment.keys;
  }
  async setMcpConfiguration(path) {
    if (!this.acquired || !this.launchEnvironment || this.spawnAttempted || this.dead || this.stopping)
      throw new Error("MIRA_MCP_CONFIGURATION_UNAVAILABLE");
    if (this.mcpConfiguration) throw new Error("MIRA_MCP_CONFIGURATION_DUPLICATE");
    if (typeof path !== "string" || path.includes("\0"))
      throw new Error("MIRA_MCP_CONFIGURATION_INVALID");
    // DP16 one-time bind: reserve the single in-flight bind token
    // synchronously after initial validation and before the first
    // filesystem await.  A concurrent call rejects as duplicate and no
    // second publication is possible; every await boundary rechecks the
    // token and the incarnation/launch state, including immediately before
    // the commit, so a late completion after retirement, launch or spawn
    // cannot publish.  A failure clears only its own token after its actual
    // IO has joined and preserves an already committed configuration.
    if (this.mcpBindInFlight) throw new Error("MIRA_MCP_CONFIGURATION_DUPLICATE");
    const token = {};
    this.mcpBindInFlight = token;
    const current = () => {
      if (
        this.mcpBindInFlight !== token ||
        this.releasePromise ||
        !this.acquired ||
        this.spawnAttempted ||
        this.dead ||
        this.stopping
      )
        throw new Error("MIRA_MCP_CONFIGURATION_UNAVAILABLE");
    };
    try {
      // The exact owned namespace path under the acquired data root must be
      // the expected real non-symlink directory before it is canonicalized:
      // otherwise realpath turns the canonicalization step into a namespace
      // escape to an external directory.
      const namespacePath = resolve(this.dataRoot, "projects-rag");
      const namespaceProbe = await lstat(namespacePath, { bigint: true });
      current();
      if (!namespaceProbe.isDirectory() || namespaceProbe.isSymbolicLink()) throw new Error("MIRA_MCP_CONFIGURATION_INVALID");
      const namespace = await realpath(namespacePath);
      current();
      const parent = await realpath(dirname(path));
      current();
      const canonical = await realpath(path);
      current();
      const parentEntry = await lstat(namespace, { bigint: true });
      current();
      const entry = await lstat(path, { bigint: true });
      current();
      if (
        parent !== namespace ||
        canonical !== resolve(path) ||
        !parentEntry.isDirectory() ||
        parentEntry.isSymbolicLink() ||
        !entry.isFile() ||
        entry.isSymbolicLink() ||
        (entry.mode & 0o777n) !== 0o600n
      ) throw new Error("MIRA_MCP_CONFIGURATION_INVALID");
      current();
      const pin = await pinMcpConfiguration(canonical, entry);
      try {
        current();
        this.mcpConfiguration = Object.freeze({
          parent: namespace, parentDev: parentEntry.dev, parentIno: parentEntry.ino,
          path: canonical, dev: entry.dev, ino: entry.ino,
        });
        this.#configurationPin = pin;
      } catch (error) {
        await pin.close();
        throw error;
      }
    } catch (error) {
      if (
        error?.message === "MIRA_MCP_CONFIGURATION_INVALID" ||
        error?.message === "MIRA_MCP_CONFIGURATION_UNAVAILABLE"
      )
        throw error;
      throw new Error("MIRA_MCP_CONFIGURATION_INVALID");
    } finally {
      if (this.mcpBindInFlight === token) this.mcpBindInFlight = undefined;
    }
  }
  async #assertMcpConfiguration() {
    const record = await verifyMcpConfiguration(this.mcpConfiguration);
    return record?.path;
  }
  async spawnAcquired() {
    if (!this.launchEnvironment && this.acquired && !this.spawnAttempted)
      this.captureLaunchEnvironment();
    return spawnAcquired({
      state: () => ({ acquired: this.acquired, lease: this.lease, spawnAttempted: this.spawnAttempted,
        mcpBindPending: this.mcpBindInFlight !== undefined, parentSignal: this.signalController.signal, dataRoot: this.dataRoot,
        initializeModelPreset: this.initializeModelPreset, binary: this.binary, llamaPort: this.llamaPort, markerPath: this.markerPath,
        legacyDigest: this.legacyDigest, markerNonce: this.markerNonce, supervisor: this.supervisor, launchEnvironment: this.launchEnvironment,
        assertMcpConfiguration: () => this.#assertMcpConfiguration() }),
      createMarker: () => this.createMarker(),
      spawnAttemptStarted: () => { this.spawnAttempted = true; },
      supervisorSpawned: (value) => { this.supervisorSpawned = value; },
      childInstalled: (child, closePromise, bearer) => {
        this.child = child;
        this.childClosePromise = closePromise;
        this.bearer = bearer;
      },
      endpointObserved: (payloadPid, port) => {
        this.payloadPid = payloadPid;
        this.llamaPort = port;
      },
      childExited: () => {
        this.dead = true;
        this.signalController.abort();
        if (!this.stopping) this.onExit?.();
      },
    });
  }
  async start() {
    await this.acquire();
    return this.spawnAcquired().catch(async (error) => {
      try {
        await this.cleanupStartupFailure();
      } catch (cleanupError) {
        error.cleanupErrors = cleanupError.errors || [cleanupError];
      }
      throw error;
    });
  }
  quiesceStartupFailure() {
    if (this.startupQuiescePromise) return this.startupQuiescePromise;
    this.stopping = true;
    this.startupQuiescePromise = (async () => {
      await this.quiesceOwnedChildren();
      if (!this.child || !this.supervisorSpawned || this.cleanChildVerdict()) return true;
      // Containment truth beyond the exit-code verdict: an exited supervisor
      // that durably removed its exact own marker proved its own owner-loss
      // group retirement.  This narrow native-clean result is classified while
      // the incarnation is retained; releaseIncarnation stays the final cleanup.
      return (this.markerRetiredByNative = this.child?.signalCode === null && this.child?.exitCode === 2 && this.markerIdentity
        && !(await this.markerExists()));
    })();
    return this.startupQuiescePromise;
  }
  cleanupStartupFailure() {
    if (this.startupFailurePromise) return this.startupFailurePromise;
    this.startupFailurePromise = (async () => {
      const failures = [];
      const capture = async (operation) => {
        try { return await operation(); } catch (error) { failures.push(error); return undefined; }
      };
      await capture(() => this.quiesceCycleAChildren());
      const nativeClean = await capture(() => this.quiesceStartupFailure());
      await capture(() => this.releaseIncarnation({ clean: failures.length === 0 && nativeClean }));
      if (failures.length)
        throw new AggregateError(failures, failures[0].message || "MIRA_STARTUP_CLEANUP_FAILED");
    })();
    return this.startupFailurePromise;
  }
  quiesceOwnedChildren() {
    if (this.childQuiescePromise) return this.childQuiescePromise;
    this.stopping = true;
    this.phase = "CHILDREN_QUIESCED";
    this.hostCommands?.cancel();
    this.auxiliaryOwner?.beginRetire();
    this.childQuiescePromise = (async () => {
      const native = (async () => {
        if (!this.child) return;
        // An already-exited child still has an outstanding physical close
        // lifetime: exitCode becomes visible after exit but before the
        // stdio/process close settles, so the close promise is the physical
        // proof in every case, not the exit code.
        if (this.child.exitCode === null) {
          closeControlInput(this.child);
          let closed = false;
          await Promise.race([this.childClosePromise.then(() => { closed = true; }), new Promise((done) => setTimeout(done, 7000))]);
          if (!closed && this.child.exitCode === null) this.child.kill("SIGKILL");
        }
        await this.childClosePromise;
      })();
      const results = await Promise.allSettled([
        this.quiesceCycleAChildren(),
        native,
        this.hostCommands?.quiesce(),
        this.auxiliaryOwner?.quiesce(),
      ]);
      const failures = results
        .filter((result) => result.status === "rejected")
        .map((result) => result.reason);
      if (failures.length) throw new AggregateError(failures, "MIRA_OWNED_CHILDREN_QUIESCE_FAILED");
    })();
    return this.childQuiescePromise;
  }
  unrefFailedDesktopLease() { return unrefFailedDesktopLease(this.lease, this.releasePromise, this.childQuiescePromise, this.primaryMarkers); }
  releaseIncarnation({ clean, desktopLauncher = false } = {}) {
    if (this.releasePromise) return this.releasePromise;
    this.releasePromise = (async () => {
      await this.quiesceOwnedChildren();
      const proven = clean ?? this.cleanChildVerdict();
      let debt;
      if (this.markerIdentity) {
        if (proven) {
          try {
            if (desktopLauncher) await this.primaryMarkers.verifyExactMarker();
            else await this.removeExactMarker();
          } catch (error) {
            // An exact marker already durably removed by the proved native
            // retirement is not a failed removal: the native proved it.
            debt = this.markerRetiredByNative && error?.message === "MIRA_CONTAINMENT_MARKER_IO" && error.cause?.code === "ENOENT" ? (this.markerIdentity = undefined) : error;
          }
        } else debt = new Error("MIRA_CONTAINMENT_CLEANUP_DEBT");
      }
      if (!debt && this.legacyIdentity) {
        try {
          const stat = await lstat(this.socketPath);
          if (!stat.isFile()) throw new Error("MIRA_LEGACY_CLEANUP_DEBT");
          const bytes = await readCheckedFile(this.socketPath, stat, "utf8");
          const again = await lstat(this.socketPath);
          if (!again.isFile()) throw new Error("MIRA_LEGACY_CLEANUP_DEBT");
          const rechecked = await readCheckedFile(this.socketPath, again, "utf8");
          if (
            stat.dev !== this.legacyIdentity.dev ||
            stat.ino !== this.legacyIdentity.ino ||
            again.dev !== stat.dev ||
            again.ino !== stat.ino ||
            bytes !== this.legacyBytes() ||
            rechecked !== this.legacyBytes()
          )
            throw new Error("MIRA_LEGACY_CLEANUP_DEBT");
          await unlink(this.socketPath);
        } catch (error) {
          debt = error;
        }
        this.legacyIdentity = undefined;
      }
      // The private MCP configuration (Documents scope secret) survives
      // exactly as long as the owned router/MCP incarnation: it is deleted
      // only after the required owned-child join above, with the committed
      // parent/file identity rechecked, and a failed deletion is retained
      // debt — the secret's file is never reported cleanly left behind.
      if (!debt && this.mcpConfiguration) {
        try {
          const record = await verifyMcpConfiguration(this.mcpConfiguration);
          await unlink(record.path);
          this.mcpConfiguration = undefined;
        } catch (error) {
          debt = error;
        }
      }
      if (debt) {
        // Containment cleanup is not proved: the incarnation lease and
        // markers are retained — the slot is not exposed to a successor
        // while this object's cleanup is explicitly unresolved.
        throw debt;
      }
      if (desktopLauncher && this.markerIdentity) await this.removeExactMarker();
      if (this.lease?.listening) await closeServer(this.lease);
      this.lease = undefined;
      this.acquired = false;
      this.phase = "RELEASED";
    })().finally(() => this.#configurationPin?.close());
    return this.releasePromise;
  }
  stop() {
    if (this.stopPromise) return this.stopPromise;
    this.stopping = true;
    this.stopPromise = this.quiesceCycleAChildren()
      .then(() => this.quiesceOwnedChildren())
      .then(() => this.releaseIncarnation({ clean: this.cleanChildVerdict() }));
    return this.stopPromise;
  }
}
export { canonicalVendorLaunchContext, probe, probeLegacySocket };
