// Projects provisions one browser root per workspace. Only the setup decision
// belongs to Projects; the browser profile and credentials are browser-owned.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export function createSearchSetup(root) {
  const marker = join(root, "search-setup-complete");
  async function complete() {
    await mkdir(root, { recursive: true, mode: 0o700 });
    await writeFile(marker, "1", { mode: 0o600 });
    return { configured: true };
  }
  return Object.freeze({
    async configured() {
      try { return (await readFile(marker, "utf8")) === "1"; }
      catch (error) { if (error.code === "ENOENT") return false; throw error; }
    },
    skipSetup: complete,
    async login(open) {
      // A previous choice is not evidence for this new sign-in attempt.
      await rm(marker, { force: true });
      if (await open() !== true) return { configured: false };
      await complete();
    },
  });
}
