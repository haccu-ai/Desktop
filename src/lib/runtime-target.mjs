// Payload identities refer to the runtime ABI, not the desktop host.
// A selector, environment variable or provider cannot change the running ABI.
export function runtimeTarget(arch) {
  if (arch !== "x64" && arch !== "arm64") throw new Error("MIRA_PLATFORM_UNSUPPORTED");
  const abi = arch === "arm64" ? "aarch64" : "x86_64";
  const components = Object.freeze({
    llama: arch === "arm64" ? "llama-runtime-linux-aarch64" : "llama-runtime-linux-x86_64-cuda",
    pi: `pi-runtime-linux-${abi}`,
    documents: `documents-service-linux-${abi}`,
    downloader: `llama-downloader-linux-${abi}`,
  });
  return Object.freeze({ arch, abi, components });
}
export const runtime = runtimeTarget(process.arch);
