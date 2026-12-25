import { createModelFileChooser } from "./native-files.mjs";
import { appleHost } from "./apple/bridge.mjs";

export async function localInference({app,signal,loadWindowsDialog}) {
  if (appleHost) {
    const {appleInference,chooseModel} = await import("./apple/inference.mjs");
    return {...await appleInference(app,signal),runModelPicker:chooseModel};
  }
  return {
    runFacts: (args, options) => app.runCycleAModelFacts(args, options),
    runFit: (args, options) => app.runCycleBFit(args, options),
    runModelPicker: createModelFileChooser({appProcess:app,loadWindowsDialog})
  };
}
