const MAX_BATCH = 16;
const DIMENSION = 384;
const REQUEST_TIMEOUT = 120000;
const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
// DP04: exactly 384 finite numbers.  Zero components are legal
// ([1,0,...,0] must pass); there is no all-nonzero or normalization rule.
const vector = (value) => Array.isArray(value) && value.length === DIMENSION && value.every((component) => Number.isFinite(component));
const overflow500 = /^input \([0-9]+ tokens\) is too large to process\. increase the physical batch size \(current batch size: [0-9]+\)$/;

export function isEmbeddingOverflow(status, payload) {
  const error = payload?.error;
  return status === 400 && error?.type === "exceed_context_size_error" ||
    status === 500 && error?.type === "server_error" && typeof error.message === "string" && overflow500.test(error.message);
}

// The local-runtime use is the sole endpoint/health/resource owner.  One
// acquired capability owns the selected model artifact and its exact lease
// epoch; embed owns the DP04 request law and release delegates to the use.
export function createEmbeddingClient({ modelArtifacts = null, acquireEmbedding, readQualification, assertIncarnation = () => {}, retirementSignal = null, fetchFn = fetch } = {}) {
  if ((modelArtifacts !== null && typeof modelArtifacts.acquire !== "function") || typeof acquireEmbedding !== "function" ||
      typeof readQualification !== "function" || typeof assertIncarnation !== "function" || typeof fetchFn !== "function" ||
      (retirementSignal !== null && !(retirementSignal instanceof AbortSignal))) fail("MIRA_EMBEDDING_CLIENT_INVALID");
  const requestVectors = async (texts, signal, lease) => {
    lease.assertCurrent();
    const requestSignal = AbortSignal.any([signal, lease.signal, AbortSignal.timeout(REQUEST_TIMEOUT)].filter(Boolean));
    requestSignal.throwIfAborted();
    const pending = fetchFn(new URL("/v1/embeddings", lease.origin), {
      method: "POST", signal: requestSignal, redirect: "error",
      headers: { authorization: `Bearer ${lease.bearer}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ model: lease.model, input: texts }),
    });
    const response = await lease.track(pending); lease.assertCurrent();
    let payload; try { payload = await lease.track(response.json()); } catch { fail("MIRA_EMBEDDING_RESPONSE_INVALID"); }
    if (!response.ok) {
      const code = isEmbeddingOverflow(response.status, payload) ? "MIRA_EMBEDDING_OVERFLOW" : "MIRA_EMBEDDING_REQUEST_FAILED";
      const error = Object.assign(new Error(code), { code, status: response.status, payload });
      throw error;
    }
    if (!payload || !Array.isArray(payload.data) || payload.data.length !== texts.length) fail("MIRA_EMBEDDING_RESPONSE_INVALID");
    const seen = new Set(); const values = [];
    for (const item of payload.data) {
      if (!item || !Number.isSafeInteger(item.index) || item.index < 0 || item.index >= texts.length || seen.has(item.index) || !vector(item.embedding)) fail("MIRA_EMBEDDING_RESPONSE_INVALID");
      seen.add(item.index); values[item.index] = Object.freeze([...item.embedding]);
    }
    if (seen.size !== texts.length) fail("MIRA_EMBEDDING_RESPONSE_INVALID");
    lease.assertCurrent(); return Object.freeze(values);
  };
  return Object.freeze({
    async acquire({ signal } = {}) {
      if (signal !== undefined && !(signal instanceof AbortSignal)) fail("MIRA_EMBEDDING_SIGNAL_INVALID");
      assertIncarnation(); retirementSignal?.throwIfAborted(); signal?.throwIfAborted();
      if (modelArtifacts === null) fail("MIRA_EMBEDDING_MODEL_ARTIFACTS_UNBOUND");
      // Offline campaign receipts are evidence, not a prerequisite for using
      // the verified upstream encoder. The local owner admits an unmeasured
      // use against its live budget and observes the actual child lifetime.
      const observed = readQualification();
      const qualification = observed?.status === "qualified" ? observed : null;
      const modelArtifact = await modelArtifacts.acquire("embedding-model", { provision: true, signal });
      if (!modelArtifact || typeof modelArtifact.id !== "string" || !modelArtifact.id ||
          typeof modelArtifact.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(modelArtifact.sha256)) fail("MIRA_EMBEDDING_ARTIFACT_INVALID");
      signal?.throwIfAborted();
      const lease = await acquireEmbedding({ modelArtifact, qualification }, signal);
      if (!lease || typeof lease.origin !== "string" || typeof lease.bearer !== "string" || typeof lease.model !== "string" ||
          !(lease.signal instanceof AbortSignal) || typeof lease.assertCurrent !== "function" || typeof lease.track !== "function" ||
          typeof lease.release !== "function" || !Number.isSafeInteger(lease.epoch)) fail("MIRA_EMBEDDING_LEASE_INVALID");
      const embed = (texts, options = {}) => {
        if (!Array.isArray(texts) || !texts.length || texts.length > MAX_BATCH || texts.some((text) => typeof text !== "string")) fail("MIRA_EMBEDDING_INPUT_INVALID");
        const embedSignal = options.signal;
        if (embedSignal !== undefined && !(embedSignal instanceof AbortSignal)) fail("MIRA_EMBEDDING_SIGNAL_INVALID");
        async function run(items, base) {
          try { return await requestVectors(items, embedSignal, lease); }
          catch (error) {
            if (error.code !== "MIRA_EMBEDDING_OVERFLOW") throw error;
            if (items.length === 1) {
              // The overflowing singleton keeps its batch-relative identity:
              // the original failed index plus the successfully completed
              // ordered prefix vectors.  Private to this client and its
              // index owner, not a new HTTP/lease/result schema.
              Object.assign(error, { overflow: { index: base, prefix: Object.freeze([]) } });
              throw error;
            }
            const half = Math.ceil(items.length / 2);
            const left = await run(items.slice(0, half), base);
            try {
              const right = await run(items.slice(half), base + half);
              return [...left, ...right];
            } catch (error) {
              // Compose the progress when the recursive right half fails:
              // this half's completed left vectors precede the inner
              // failure's own completed prefix, in original order.
              if (error.code === "MIRA_EMBEDDING_OVERFLOW" && error.overflow)
                Object.assign(error, { overflow: { index: error.overflow.index, prefix: [...left, ...error.overflow.prefix] } });
              throw error;
            }
          }
        }
        return run(texts, 0);
      };
      return Object.freeze({ modelArtifact, epoch: lease.epoch, assertCurrent: lease.assertCurrent, release: lease.release, embed });
    },
  });
}
