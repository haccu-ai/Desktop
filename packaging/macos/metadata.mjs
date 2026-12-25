// Stage on the build host, before copying inputs to the Mac. No build-time
// JavaScript runtime is required on a user's Mac.
import { readFileSync } from "node:fs";
import { FIRST_RUN_WIDTH, FIRST_RUN_HEIGHT } from "../../src/shims/desktop-window.mjs";
import { claudeStore } from "../../src/shims/claude-browser.mjs";
const here = path => new URL(path, import.meta.url);
const product = JSON.parse(readFileSync(here("../../config/product.json"), "utf8"));
const match = /^v(\d+\.\d+\.\d+)\.(\d+)b?$/.exec(product.displayVersion);
if (!match || match[1] !== product.version) throw Error("Inconsistent release metadata");
const settings = {
  CFBundleShortVersionString: match[1], CFBundleVersion: match[2],
  FirstWidth: FIRST_RUN_WIDTH, FirstHeight: FIRST_RUN_HEIGHT,
  ClaudeStore: claudeStore,
};
const plist = readFileSync(here("Info.plist"), "utf8");
const entries = Object.entries(settings).map(([key,value]) => {
  const type = typeof value === "number" ? "integer" : "string";
  return `<key>${key}</key><${type}>${value}</${type}>`;
});
process.stdout.write(plist.replace("</dict>", entries.join("\n")+"\n</dict>"));
