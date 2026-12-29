// #818: measured 1 GiB on a 16 GiB host avoids swap growth while retaining
// a long Q8 prompt. Scale that ceiling down when less than half of RAM is
// available at launch. This is not the active KV cache or a model-fit test.
func metalPromptCacheMiB(total:UInt64, free:UInt64) -> UInt64 {
    min(total / 16, free / 8) / (1024 * 1024)
}

func workerEnvironment(device:String, memory:() throws -> (total:UInt64,free:UInt64)) -> [String:String] {
    var environment = ["PATH":"/usr/bin:/bin","LLAMA_SERVER_ROUTER_PORT":"0"]
    guard device.hasPrefix("MTL") else { return environment }
    // Let Metal reclaim idle pages without unloading the model. If both
    // host probes failed, forgo optional snapshots rather than assume 8 GiB.
    environment["GGML_METAL_RESIDENCY_KEEP_ALIVE_S"] = "3"
    let limit = (try? memory()).map { metalPromptCacheMiB(total:$0.total,free:$0.free) } ?? 0
    if limit < 8192 { environment["LLAMA_ARG_CACHE_RAM"] = String(limit) }
    return environment
}
