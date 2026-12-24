import { dirname, join, isAbsolute } from "node:path";
import { existsSync } from "node:fs";

// All llama executables (including auxiliary jobs) must see the same devices.
// Use the system loader: no injected drivers, layers or forced software devices.
export function canonicalVendorLaunchContext(executable, baseEnv = process.env) {
  const env = { ...baseEnv };
  for (const key of Object.keys(env)) {
    if (/^(?:LD_LIBRARY_PATH|LD_PRELOAD|LD_AUDIT|GGML_BACKEND_PATH|GGML_VK_VISIBLE_DEVICES|VK_.+|MESA_VK_DEVICE_SELECT(?:_FORCE_DEFAULT_DEVICE)?)$/.test(key)) delete env[key];
  }
  // Do not let Vulkan reopen NVIDIA devices hidden by an explicit CUDA mask.
  if (env.CUDA_VISIBLE_DEVICES !== undefined) env.VK_LOADER_DRIVERS_DISABLE = "*nvidia*,*nouveau*";
  if (baseEnv.VK_LOADER_DRIVERS_DISABLE === "*") env.VK_LOADER_DRIVERS_DISABLE = "*";
  return { cwd: dirname(executable), env };
}

// Qualify once per app incarnation, never in the long-lived router. If a driver
// hangs, crashes or cannot allocate, isolate Vulkan, not CPU or CUDA. Retry it
// naturally next start. Do not install a global ICD or change process.env.
export async function qualifyGraphics(binary, run, signal, present = existsSync) {
  if (!isAbsolute(binary || "") || !present(join(dirname(binary), "libggml-vulkan.so")))
    return canonicalVendorLaunchContext;
  const bind = driver => executable => {
    const launch = canonicalVendorLaunchContext(executable);
    if (driver) launch.env.VK_DRIVER_FILES = driver;
    return launch;
  };
  const disabled = bind("/dev/null");
  if (process.env.VK_LOADER_DRIVERS_DISABLE === "*") return disabled;
  const bridge = present("/dev/dxg") ? join(dirname(binary), "../lib/dzn.json") : null;
  if (bridge && !present(bridge)) return disabled;
  const context = bind(bridge);
  const helper = join(dirname(binary), "mira-cycle-a-facts");
  try {
    const { stdout } = await run(helper, ["qualify"], { timeout: 12000, signal, context: context(helper) });
    signal.throwIfAborted();
    const result = JSON.parse(stdout);
    if (result.v === 1 && Array.isArray(result.devices) && result.devices.some(d =>
      /^Vulkan\d+$/.test(d.name) && (d.type === 1 || d.type === 2) && d.totalBytes > 0 &&
      d.description && !/NVIDIA/i.test(d.description))) return context;
  } catch {
    signal.throwIfAborted();
  }
  return disabled;
}
