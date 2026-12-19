import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// Cycle B's explicitly authorized selection-state/selection-transaction/router
// owners are checked by its own bounded proof map. They do not broaden these
// Cycle-A facts/browse residuals: no fit/load or intent writer belongs here.
const files = ["src/plugins/local-runtime/model-facts.mjs", "src/plugins/local-runtime/gpu-facts.mjs", "src/plugins/local-runtime/gpu-policy.mjs", "src/plugins/local-runtime/profile-policy.mjs", "src/plugins/local-runtime/browse-service.mjs", "src/shims/app-process.mjs", "src/shims/ui-host.mjs", "src/shims/cycle-a-browser-bridge.js"];
const contents = (await Promise.all(files.map(async (file) => { try { return [file, await readFile(resolve(root, file), "utf8")]; } catch (error) { if (error?.code === "ENOENT") return null; throw error; } }))).filter(Boolean);
const forbidden = [/llama_init_from_model/, /router\.(?:load|unload)\(/, /model-selection\.json/, /@playwright\/test/, /shell\s*:\s*true/, /nvidia-smi[\s\S]{0,120}app-process/i];
for (const [file, source] of contents) for (const pattern of forbidden) if (pattern.test(source)) throw new Error(`PHASE3_CYCLE_A_FORBIDDEN_${file}`);
try { execFileSync("git", ["diff", "--exit-code", "793f1f6398a687a443762fe7b767cb9335289885", "--", "src/ui"], { cwd: root, stdio: "ignore" }); } catch { throw new Error("PHASE3_CYCLE_A_FROZEN_UI_MUTATED"); }
