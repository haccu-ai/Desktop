// Projects provisions one browser root per workspace. Only the setup decision
// belongs to Projects; the browser profile and credentials are browser-owned.
import { lstat, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { readCheckedFile } from "../../lib/checked-read.mjs";
import { atomicReplaceFile } from "../../lib/atomic-file.mjs";

export function createSearchSetup(root) {
  const marker = join(root, "search-setup-complete");
  async function checkRoot() {
    const info = await lstat(root);
    if (!info.isDirectory() || info.uid !== process.getuid()) throw Error("MIRA_SEARCH_BROWSER_PROFILE_UNSAFE");
  }
  async function complete() {
    await mkdir(root, { recursive: true, mode: 0o700 });
    await checkRoot();
    await atomicReplaceFile(marker, "1");
    return { configured: true };
  }
  return Object.freeze({
    async configured() {
      try {
        await checkRoot();
        const info = await lstat(marker);
        return info.isFile() && info.nlink === 1 && info.size === 1 && info.uid === process.getuid() &&
          (await readCheckedFile(marker, info, "utf8")) === "1";
      } catch (error) { if (error.code === "ENOENT") return false; throw error; }
    },
    skipSetup: complete,
    async login(open) {
      // A previous choice is not evidence for this new sign-in attempt.
      try { await checkRoot(); await rm(marker, { force: true }); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      if (await open() !== true) return { configured: false };
      await complete();
    },
  });
}
