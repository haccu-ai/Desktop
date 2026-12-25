import { hostCall } from "./bridge.mjs";

// Match guest-router.cpp. Managed CPU specialists live entirely inside
// the guest. Never send their paths or files to the native worker.
const imported = file => typeof file === "string" && file.startsWith("/mnt/haccu-models/");

export async function appleInference(app, signal) {
  // Probe once per incarnation. A failed optional backend must not prevent a
  // provider-only launch. The shared CPU path remains available.
  let qualified = false;
  try {
    const response = await hostCall(["qualify"], {signal, timeout:12000});
    qualified = response.status === 0 && JSON.parse(response.stdout).devices.some(d => /^MTL\d+$/.test(d.name));
  } catch { signal?.throwIfAborted(); }
  const invoke = async (args, options) => {
    const result = await hostCall(args, {signal:AbortSignal.any([signal,options?.signal].filter(Boolean))});
    if (result.status !== 0 && !(args[0] === "projector" && result.status === 3))
      throw Error("PHASE3_CYCLE_A_HELPER_FAILED");
    return {stdout:args[0] === "fit" ? Buffer.from(result.stdout) : result.stdout, exitCode:result.status};
  };
  return {
    async syncFolder(path) {
      if (!imported(path)) return;
      const result = await hostCall(["refresh-models",path.split("/").at(-1)], {signal});
      if (result.status !== 0) throw Error("MIRA_MODEL_REFRESH_FAILED");
    },
    runFacts(args, options) {
      if (args[0] === "devices") return qualified ? invoke(args,options) : Promise.resolve({stdout:'{"v":1,"devices":[]}'});
      if (args[0] === "projector" && imported(args[3])) return invoke(args,options);
      return app.runCycleAModelFacts(args,options);
    },
    runFit(args,options) {
      const model = args.indexOf("--model");
      if (model >= 0 && imported(args[model+1])) return invoke(["fit",...args],options);
      return app.runCycleBFit(args,options);
    },
    ram: async signal => {
      const {totalBytes,freeBytes} = await hostCall(["memory"],{signal});
      // On M2 Pro, Metal warm-up consumed up to ~0.9 GiB beyond the
      // vendor buffer estimate. Leave headroom during discovery only.
      return {totalBytes,freeBytes, sharedStartupBytes:1024 ** 3};
    }
  };
}

export async function chooseModel({ signal, directory = false, currentLibrary } = {}) {
  const args = [directory ? "model-folder" : "model-file"];
  if (directory && imported(currentLibrary)) args.push(currentLibrary.split("/").at(-1));
  const result = await hostCall(args,{signal,timeout:600000});
  if (result.status !== 0 || typeof result.path !== "string") throw Error("MIRA_MODEL_PICKER_FAILED");
  return {stdout: result.path};
}
