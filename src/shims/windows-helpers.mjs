import { readFile } from "node:fs/promises";
import { join } from "node:path";

// Keep only required dependencies inside each bounded, encoded command.
// File handoffs do not need discovery; compose checks the current default again.
const helpers = Object.freeze({
  "share-list":["mail","share"],
  share:["share"],
  mail:["mail","compose"],
  "login-return":["window-owner","login-return","desktop"],
  desktop:["window-owner","desktop"],
  dialog:["window-owner","dialog"],
  imports:["window-owner","import-desktop"]
});
export async function windowsHelper(root, kind) {
  if (!Object.hasOwn(helpers,kind)) throw new Error("MIRA_NATIVE_DIALOG_INVALID");
  return (await Promise.all(helpers[kind].map(name =>
    readFile(join(root,"src/shims","windows-"+name+".ps1"),"utf8")))).join("\n");
}
