#include <llama.h>
#include <ggml-backend.h>

#include <cstdio>
#include <cstring>
#include <iostream>
#include <string>

static std::string json_escape(const char * value) {
    std::string out;
    for (const unsigned char c : std::string(value ? value : "")) {
        if (c == '\\' || c == '"') { out += '\\'; out += c; }
        else if (c < 0x20) { char encoded[7]; std::snprintf(encoded, sizeof encoded, "\\u%04x", c); out += encoded; }
        else out += c;
    }
    return out;
}

static std::string meta(const llama_model * model, const char * key) {
    char buffer[4096]{};
    return llama_model_meta_val_str(model, key, buffer, sizeof buffer) >= 0 ? std::string(buffer) : std::string();
}

static void discard_llama_log(ggml_log_level, const char *, void *) {}

static const char * pooling_name(const enum llama_pooling_type pooling) {
    switch (pooling) {
        case LLAMA_POOLING_TYPE_NONE: return "none";
        case LLAMA_POOLING_TYPE_MEAN: return "mean";
        case LLAMA_POOLING_TYPE_CLS: return "cls";
        case LLAMA_POOLING_TYPE_LAST: return "last";
        case LLAMA_POOLING_TYPE_RANK: return "rank";
        default: return "unspecified";
    }
}

static llama_model * metadata_model(const char * path) {
    llama_model_params params = llama_model_default_params();
    params.vocab_only = false;
    params.no_alloc = true;
    params.load_mode = LLAMA_LOAD_MODE_NONE;
    params.n_gpu_layers = 0;
    return llama_model_load_from_file(path, params);
}

static int inspect_model(const char * path) {
    llama_log_set(discard_llama_log, nullptr);
    llama_backend_init();
    llama_model * model = metadata_model(path);
    if (!model) { llama_backend_free(); return 2; }
    char description[4096]{};
    llama_model_desc(model, description, sizeof description);
    const auto architecture = meta(model, "general.architecture");
    std::cout << "{\"v\":1,\"description\":\"" << json_escape(description)
              << "\",\"architecture\":\"" << json_escape(architecture.c_str())
              << "\",\"pooling\":\"" << pooling_name(llama_model_pooling_type(model))
              << "\",\"attentionCausal\":" << (llama_model_is_causal(model) ? "true" : "false")
              << ",\"hasEncoder\":" << (llama_model_has_encoder(model) ? "true" : "false")
              << ",\"hasDecoder\":" << (llama_model_has_decoder(model) ? "true" : "false")
              << ",\"nativeContext\":" << llama_model_n_ctx_train(model)
              << ",\"layerCount\":" << llama_model_n_layer(model)
              << ",\"expertCount\":" << llama_model_n_expert(model)
              << ",\"tensorBytes\":" << llama_model_size(model)
              << ",\"parameterCount\":" << llama_model_n_params(model) << "}\n";
    llama_model_free(model);
    llama_backend_free();
    return 0;
}

static int inspect_devices(bool qualify) {
    llama_log_set(discard_llama_log, nullptr);
    llama_backend_init();
    std::cout << "{\"v\":1,\"devices\":[";
    bool emitted = false;
    for (size_t index = 0; index < ggml_backend_dev_count(); ++index) {
        ggml_backend_dev_props props{};
        ggml_backend_dev_get_props(ggml_backend_dev_get(index), &props);
        if (props.type != GGML_BACKEND_DEVICE_TYPE_GPU && props.type != GGML_BACKEND_DEVICE_TYPE_IGPU) continue;
        // Virtual adapters may expose no PCI address. Pass that absence through;
        // the common selector must never persist a transient Vulkan ordinal as identity.
        const bool has_id = props.device_id && *props.device_id;
        if (!has_id && std::strncmp(props.name, "Vulkan", 6) != 0) continue;
        if (qualify && std::strncmp(props.name, "Vulkan", 6) == 0 &&
            !std::strstr(props.description, "NVIDIA")) {
            // Only the disposable probe process touches an unproven driver.
            ggml_backend_t backend = ggml_backend_dev_init(ggml_backend_dev_get(index), nullptr);
            if (!backend) return 1;
            ggml_backend_buffer_t buffer = ggml_backend_alloc_buffer(backend, 4096);
            if (!buffer) return 1;
            ggml_backend_buffer_clear(buffer, 0);
            ggml_backend_synchronize(backend);
            ggml_backend_buffer_free(buffer);
            ggml_backend_free(backend);
        }
        if (emitted) std::cout << ',';
        emitted = true;
        std::cout << "{\"id\":\"" << json_escape(has_id ? props.device_id : "")
                  << "\",\"name\":\"" << json_escape(props.name)
                  << "\",\"description\":\"" << json_escape(props.description)
                  << "\",\"type\":" << static_cast<int>(props.type)
                  << ",\"freeBytes\":" << props.memory_free << ",\"totalBytes\":" << props.memory_total << '}';
    }
    std::cout << "]}\n";
    llama_backend_free();
    return 0;
}

#include "projector.hpp"

int main(int argc, char ** argv) {
    if (argc == 5 && std::strcmp(argv[1], "projector") == 0) return inspect_projector(argv[2], argv[3], argv[4]);
    if (argc == 3 && std::strcmp(argv[1], "model") == 0) return inspect_model(argv[2]);
    if (argc == 2 && std::strcmp(argv[1], "devices") == 0) return inspect_devices(false);
    if (argc == 2 && std::strcmp(argv[1], "qualify") == 0) return inspect_devices(true);
    return 64;
}
