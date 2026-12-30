// Read only capabilities advertised by the endpoint. An ID alone carries no modality.
const limit = (...values) => values.find(n => Number.isSafeInteger(n) && n > 0) || 0;
export function catalogueDetails(model) {
  const modes = model.architecture?.input_modalities ?? model.input_modalities ?? model.input;
  return { id: model.id, contextWindow: limit(model.context_length, model.context_window, model.max_model_len,
    // llama.cpp advertises the active slot here, not the training ceiling.
    model.owned_by === "llamacpp" ? model.meta?.n_ctx : undefined),
    maxTokens: limit(model.top_provider?.max_completion_tokens, model.max_output_tokens, model.max_completion_tokens),
    input: Array.isArray(modes) ? (modes.includes("image") ? ["text", "image"] : ["text"]) : undefined,
    reasoning: typeof model.reasoning === "boolean" ? model.reasoning :
      Array.isArray(model.supported_parameters) && model.supported_parameters.includes("reasoning") ? true : undefined,
    generation: Array.isArray(model.supported_endpoints) && model.supported_endpoints.some(path =>
      path === "/v1/images/generations" || path === "/images/generations"),
    transcription: Array.isArray(model.supported_endpoints) && model.supported_endpoints.some(path =>
      path === "/v1/audio/transcriptions" || path === "/audio/transcriptions"),
    nativeDetails: model.owned_by === "ollama" };
}
export async function selectedDetails(profile, model, signal, fetchFn) {
  // Some compatible servers also advertise the Ollama protocol. Read public
  // metadata only; never forward a stored credential outside its API base URL.
  const url = new URL(profile.baseUrl);
  if (!model.nativeDetails || !url.pathname.endsWith("/v1")) return model;
  url.pathname = url.pathname.slice(0, -3) + "/api/show";
  try {
    const response = await fetchFn(url, { method: "POST", redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      headers: { "content-type": "application/json" }, body: JSON.stringify({ model: model.id }) });
    if (!response.ok) { await response.body?.cancel(); return model; }
    const chunks = []; let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) return model;
      chunks.push(chunk);
    }
    const details = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const info = details.model_info || {};
    return { ...model, contextWindow: limit(model.contextWindow, info[info["general.architecture"] + ".context_length"]),
      reasoning: Array.isArray(details.capabilities) ? details.capabilities.includes("thinking") : model.reasoning,
      input: Array.isArray(details.capabilities) ? (details.capabilities.includes("vision") ? ["text", "image"] : ["text"]) : model.input };
  } catch { signal.throwIfAborted(); return model; }
}
