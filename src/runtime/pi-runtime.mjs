import {abortPiSession,piSessionBusy} from "./pi-settlement.mjs";
import {runWorkerSession} from "./pi-worker.mjs";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ModelRuntime, SettingsManager, SessionManager, createAgentSessionServices, createAgentSessionFromServices } from "@earendil-works/pi-coding-agent";
import { providerProfilesFactory } from "../plugins/provider-profiles/index.mjs";
import { createProductSession, controlledLoaderOptions, verifyControlledFactories } from "./product-session.mjs";
import { localRuntimeIncarnationRegistrationFactory } from "../plugins/local-runtime/index.mjs";

const loaderOptions = controlledLoaderOptions;
const liveOwners = new Set();
export class PiRuntimeOwner {
  #runtime;
  #sessions = new Set();
  #inflight = new Set();
  #products = new Set();
  #providerUsed = false;
  #projectionMemo = new Map();
  constructor({ dataRoot, repoRoot, localRuntime, signal, providerProfiles, createProviderService,
    registrationFactory = localRuntimeIncarnationRegistrationFactory,
    sessionServicesFactory = createAgentSessionServices, agentSessionFactory = createAgentSessionFromServices }) {
    if (createProviderService !== undefined && typeof createProviderService !== "function") throw new TypeError("MIRA_PROVIDER_FACTORY_INVALID");
    this.dataRoot = resolve(dataRoot); this.repoRoot = repoRoot; this.localRuntime = localRuntime;
    this.providerProfiles = providerProfiles; this.createProviderService = createProviderService;
    this.signal = signal; this.registrationFactory = registrationFactory;
    this.sessionServicesFactory = sessionServicesFactory; this.agentSessionFactory = agentSessionFactory;
    this.generation = 1; this.ready = false; this.retireController = new AbortController();
  }
  get hasActiveTurn() { return [...this.#sessions].some(piSessionBusy); }
  get activeSessionCount() { return this.#sessions.size; }
  // F0-15 — this is the first Pi1.5 writable runtime construction: the
  // dataRoot/pi mkdir and ModelRuntime.create (AuthStorage.ensureFileExists
  // on auth.json) below are the earliest new-runtime store writes. The
  // top-level caller durably seals PREPARED before this method can run and
  // durably transitions to NEW_RUNTIME_MAY_HAVE_WRITTEN before invoking it,
  // before this selected runtime writes. Current source never substitutes
  // a cached legacy payload; any OLD recovery requires its coherent OLD
  // source/selector fixture, outside this live application path.
  async start() {
    if (this.#runtime) throw new Error("PHASE2_RUNTIME_ALREADY_LIVE");
    if (this.#providerUsed && this.providerProfiles && !this.createProviderService) throw new Error("MIRA_PROVIDER_REPLACEMENT_FACTORY_REQUIRED");
    if (liveOwners.has(this.dataRoot)) throw new Error("PHASE2_RUNTIME_OWNER_ALREADY_LIVE");
    liveOwners.add(this.dataRoot);
    try {
    this.retireController = new AbortController(); await mkdir(join(this.dataRoot, "pi"), { recursive: true });
    this.#runtime = await ModelRuntime.create({ authPath: join(this.dataRoot, "pi", "auth.json"), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
    try { await this.#runtime.listCredentials({ signal: this.retireController.signal }); } catch { throw new Error("PROVIDER_CREDENTIAL_STATE_UNREADABLE"); }
    if (this.createProviderService) {
      const service = this.createProviderService({ generation: this.generation });
      if (!service || typeof service.activate !== "function" || typeof service.retireRuntime !== "function" || typeof service.quiesce !== "function") throw new Error("MIRA_PROVIDER_FACTORY_INVALID");
      this.providerProfiles = service;
    }
    this.localRuntime.beginRuntimeGeneration();
    const factories = [{ name: "local-runtime-registration", factory: this.registrationFactory(this.localRuntime) }];
    if (this.providerProfiles) {
      this.#providerUsed = true;
      factories.push({ name: "provider-profiles", factory: providerProfilesFactory(this.providerProfiles, this.#runtime,
        AbortSignal.any([this.retireController.signal, ...(this.signal ? [this.signal] : [])])) });
    }
    const services = await createAgentSessionServices({ cwd: this.repoRoot, agentDir: join(this.dataRoot, "pi"), modelRuntime: this.#runtime, settingsManager: SettingsManager.inMemory({}), resourceLoaderOptions: loaderOptions(factories) });
    verifyControlledFactories(services, factories);
    await this.refresh(); this.ready = true;
    } catch (error) { this.retireController.abort(); this.providerProfiles?.retireRuntime(); await this.providerProfiles?.quiesce(); await this.#runtime?.dispose(); liveOwners.delete(this.dataRoot); this.#runtime = undefined; this.#projectionMemo.clear(); throw error; }
  }
  assertCurrent(generation) { if (!this.ready || generation !== this.generation) throw new Error("PHASE2_RUNTIME_RETIRED"); }
  track(promise) { this.#inflight.add(promise); promise.finally(() => this.#inflight.delete(promise)).catch(() => {}); return promise; }
  async refresh() {
    const runtime = this.#runtime, generation = this.generation;
    if (!runtime || this.retireController.signal.aborted) throw new Error("PHASE2_RUNTIME_RETIRED");
    return this.track((async () => {
      const result = await runtime.refresh({ providers: ["llama.cpp"], allowNetwork: true, signal: AbortSignal.any([this.signal, this.retireController.signal, AbortSignal.timeout(15_000)].filter(Boolean)) });
      if (runtime !== this.#runtime || generation !== this.generation || this.retireController.signal.aborted) throw new Error("PHASE2_RUNTIME_RETIRED");
      return result;
    })());
  }
  // F0-15 / Pi1.5.0 — Pi re-derives provider model objects on every refresh,
  // including the store-rehydration refresh that createAgentSessionServices
  // performs inside every product-session construction (structuredClone of
  // the persisted models). The owner's identity-bound currentness checks
  // (selection capture/assert and the qualification capture) require the
  // exact canonical projection to keep one object reference while its
  // content is unchanged; any content change publishes the fresh object.
  // The memo is therefore keyed by a full content digest of the projection.
  #projectionDigest(model) { return JSON.stringify({ id: model.id, name: model.name, provider: model.provider, api: model.api, baseUrl: model.baseUrl, reasoning: model.reasoning, thinkingLevelMap: model.thinkingLevelMap, samplingParamsByThinkingLevel: model.samplingParamsByThinkingLevel, input: model.input, cost: model.cost, contextWindow: model.contextWindow, maxTokens: model.maxTokens, compat: model.compat }); }
  getProjectedModel(modelId) { this.assertCurrent(this.generation); const current = this.#runtime.getModel("llama.cpp", modelId) || null; if (!current) { this.#projectionMemo.delete(modelId); return null; } const digest = this.#projectionDigest(current); const cached = this.#projectionMemo.get(modelId); if (cached && cached.digest === digest) return cached.model; const entry = Object.freeze({ digest, model: current }); this.#projectionMemo.set(modelId, entry); return current; }
  projection(modelId) { const model = this.getProjectedModel(modelId); return model ? Object.freeze({ provider: model.provider, id: model.id }) : null; }
  // Product-only canonical lookup; profiles/role owners still decide admission and revision.
  get controlledProviderRegistrations() { return (this.#runtime?.getRegisteredProviderIds() ?? []).filter(id => !id.startsWith("mira-compatible-")).sort(); }
  getModel(provider, modelId) { this.assertCurrent(this.generation); return this.#runtime.getModel(provider, modelId) || null; }
  async createProductSession(options) {
    const generation = this.generation; this.assertCurrent(generation);
    if (typeof options.assertTargetCurrent !== "function") throw new Error("MIRA_PRODUCT_TARGET_NOT_CANONICAL");
    options.assertTargetCurrent(options.model);
    return this.track(createProductSession({ ...options,
      modelRuntime: this.#runtime, cwd: this.repoRoot, agentDir: join(this.dataRoot, "pi"),
      // R02-B.6: the product binding requires the exact services
      // settingsManager reference. Pi settings stay in memory for the
      // product lifetime and are never persisted to disk under the repo.
      settingsManager: SettingsManager.inMemory({ cacheWarming: "idle" }),
      assertRuntimeCurrent: () => this.assertCurrent(generation),
      sessionServicesFactory: this.sessionServicesFactory, agentSessionFactory: this.agentSessionFactory,
      registerSession: (handle) => { this.#products.add(handle); this.#sessions.add(handle.session); },
      unregisterSession: (handle) => { this.#products.delete(handle); this.#sessions.delete(handle.session); },
    }));
  }
  async createSession(modelId) { return this.track(this.#createSession(modelId)); }
  async #createSession(modelId) {
    const generation = this.generation; this.assertCurrent(generation);
    const model = this.getProjectedModel(modelId); if (!model) throw new Error("PHASE2_MODEL_UNAVAILABLE");
    const services = await this.sessionServicesFactory({ cwd: this.repoRoot, agentDir: join(this.dataRoot, "pi"), modelRuntime: this.#runtime, settingsManager: SettingsManager.inMemory({}), resourceLoaderOptions: loaderOptions() }); this.assertCurrent(generation);
    if (services.diagnostics.some((d) => d.type === "error") || services.resourceLoader.getExtensions().errors.length || services.resourceLoader.getExtensions().extensions.length) throw new Error("PHASE2_SESSION_SERVICES_FAILED");
    const result = await this.agentSessionFactory({ services, sessionManager: SessionManager.inMemory(this.repoRoot), model, noTools: "all" });
    const session = result.session; if (!this.ready || generation !== this.generation || session.model.provider !== "llama.cpp" || session.model.id !== modelId || session.getActiveToolNames().length) { session.dispose(); throw new Error("PHASE2_RUNTIME_RETIRED"); }
    this.#sessions.add(session);
    return {
      prompt: (text) => this.track((async () => { this.assertCurrent(generation); const result=await session.prompt(text); this.assertCurrent(generation); return result; })()),
      worker: options => this.track(runWorkerSession(session,{...options,
        assertCurrent:()=>{this.assertCurrent(generation);options.assertCurrent()}})),
      promptForSmoke: (text) => this.track((async () => {
        this.assertCurrent(generation); let output = "";
        const unsubscribe = session.subscribe((event) => { if (event.type === "message_update" && event.message.role === "assistant" && event.assistantMessageEvent.type === "text_delta") output += event.assistantMessageEvent.delta; });
        try { await session.prompt(text); this.assertCurrent(generation); } finally { unsubscribe(); }
        if (!output.trim()) throw new Error("PHASE2_INFERENCE_NO_TEXT_DELTA"); return output;
      })()),
      dispose: () => { session.dispose(); this.#sessions.delete(session); }
    };
  }
  async retire() {
    if (this.retirePromise) return this.retirePromise;
    if (!this.ready && !this.#runtime) return;
    this.ready = false; this.generation++; this.retireController.abort(); this.providerProfiles?.retireRuntime();
    const sessions = [...this.#sessions], products = [...this.#products];
    for (const product of products) product.retire();
    this.retirePromise = (async () => {
      const aborting = new Set();
      const requestAbort = (session) => {
        if (aborting.has(session)) { if (session.isBashRunning) session.abortBash(); return; }
        const pending = abortPiSession(session).catch(() => {}).finally(() => aborting.delete(session));
        aborting.add(session); return pending;
      };
      for (const session of sessions) requestAbort(session);
      const deadline = performance.now() + 15_000;
      // These joins hold ownership beyond an expired caller wait; timeout is debt, not release.
      let productsSettled = false;
      const productSettlement = Promise.all([...products.map(product => product.dispose()), this.providerProfiles?.quiesce()]);
      productSettlement.then(() => { productsSettled = true; }, () => { productsSettled = true; });
      while (aborting.size || this.#inflight.size || !productsSettled ||
        sessions.some(piSessionBusy)) {
        if (performance.now() > deadline) throw new Error("MIRA_PI_QUIESCE_TIMEOUT");
        for (const session of sessions) if (piSessionBusy(session)) requestAbort(session);
        await new Promise(done => setTimeout(done, 10));
      }
      await productSettlement;
      for (const session of this.#sessions) session.dispose();
      await this.#runtime?.dispose();
      this.#sessions.clear(); this.#runtime = undefined; this.#projectionMemo.clear(); liveOwners.delete(this.dataRoot);
    })();
    try { return await this.retirePromise; } finally { this.retirePromise = undefined; }
  }

  async replace() {
    if (this.providerProfiles && !this.createProviderService) throw new Error("MIRA_PROVIDER_REPLACEMENT_FACTORY_REQUIRED");
    await this.retire(); await this.start();
  }
}
