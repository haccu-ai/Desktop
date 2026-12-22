// File operations only. Never add an implicit root to the command sandbox or
// to the persistent registry. The browser holds Ask calls for a one-shot grant.
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { aliasesForIdentity } from "./location-mounts.mjs";

const inside = (path, root) => root === "/" || path === root || path.startsWith(root + "/");
const secrets = [".config/haccu", ".local/share/local-llm-desktop", ".ssh", ".gnupg", ".aws", ".azure", ".kube", ".netrc", ".git-credentials",
  ".config/gh", ".config/chromium", ".config/haccu-claude-browser", ".config/google-chrome", ".mozilla/firefox",
  "AppData/Local/Microsoft/Edge/User Data", "AppData/Local/Google/Chrome/User Data", ".config/gcloud", ".docker/config.json", ".pi/agent/auth.json",
  "AppData/Local/Microsoft/Credentials", "AppData/Roaming/Microsoft/Credentials",
  "AppData/Roaming/Microsoft/Protect"];

export function fileAccessPolicy(policy) {
  const windows = process.env.MIRA_WINDOWS_USER_HOME;
  const roots = [
    "/proc", "/sys", "/dev", "/run", "/etc/shadow", "/etc/gshadow",
    ...policy.controlRoots,
    // The wrapper supplies the actual MSI location. If it is missing, guard the programs tree.
    ...(windows ? [process.env.MIRA_WINDOWS_BROWSER_HOST || join(windows,"AppData/Local/Programs"),
      process.env.MIRA_WINDOWS_BROWSER_DATA_ROOT].filter(Boolean) : []),
    ...policy.registry.filter(row => !row.included || row.status !== "available")
      .flatMap(row => [row.displayPath, row.canonicalPath]).filter(Boolean),
    ...secrets.map(name => join(windows || homedir(),name)),
  ];
  const fold = path => windows ? path.toLowerCase() : path;
  const denied = roots.map(root => fold(resolve(root)));
  return Object.freeze({...policy, fileScope(path,identity) {
    for (const candidate of [path, ...aliasesForIdentity(identity,policy.mounts)]) {
      const value = fold(candidate);
      if (windows && (/^\/mnt\/[a-z](?:\/|$)/i.test(windows) && !/^\/mnt\/[a-z](?:\/|$)/i.test(value)
          || /[:]|[. ](?:\/|$)/.test(value))) return false;
      if (denied.some(root => inside(value,root)) || value.split("/").includes(".agentdenied")) return false;
    }
    return true;
  }});
}
