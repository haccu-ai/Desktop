// Isolate the unstable mtmd estimate at the pinned vendor boundary. Same
// defaults as server-context; only text model metadata, no weights or inference context.
#include "common.h"
#include "mtmd.h"

static int inspect_projector(const char * path, const char * device, const char * text_path) {
    llama_log_set(discard_llama_log, nullptr);
    llama_backend_init();
    common_params defaults{};
    postprocess_cpu_params(defaults.cpuparams);
    if (defaults.fit_params_target.empty()) return 2;
    for (const auto margin : defaults.fit_params_target) {
        if (margin != defaults.fit_params_target.front()) return 2;
    }
    auto params = mtmd_context_params_default();
    params.n_threads = defaults.cpuparams.n_threads;
    params.use_gpu = defaults.mmproj_use_gpu && std::strcmp(device, "none") != 0;
    params.device = params.use_gpu ? ggml_backend_dev_by_name(device) : nullptr;
    if (params.use_gpu && !params.device) return 2;
    params.print_timings = false;
    params.flash_attn_type = defaults.flash_attn_type;
    params.image_min_tokens = defaults.image_min_tokens;
    params.image_max_tokens = defaults.image_max_tokens;
    params.batch_max_tokens = defaults.mtmd_batch_max_tokens;
    params.warmup = defaults.warmup;
    llama_model * model = metadata_model(text_path);
    if (!model) return 2;
    const auto estimate = mtmd_get_memory_usage_for_model(path, params, model);
    llama_model_free(model);
    // Only vendor rejection of the optional pair is recoverable as text-only.
    if (estimate.backend_mem_usage.empty()) { llama_backend_free(); return 3; }
    size_t host = 0, accelerator = 0;
    for (const auto & entry : estimate.backend_mem_usage) {
        if (!entry.first || entry.second > SIZE_MAX - host - accelerator) return 2;
        if (ggml_backend_dev_type(entry.first) == GGML_BACKEND_DEVICE_TYPE_CPU) host += entry.second;
        else if (entry.first == params.device) accelerator += entry.second;
        else return 2;
    }
    std::cout << "{\"host\":" << host << ",\"accelerator\":" << accelerator
              << ",\"margin\":" << defaults.fit_params_target.at(0)
              << ",\"maxTokens\":" << estimate.image_max_tokens
              << ",\"nonCausal\":" << (estimate.use_non_causal ? "true" : "false") << "}\n";
    llama_backend_free();
    return 0;
}
