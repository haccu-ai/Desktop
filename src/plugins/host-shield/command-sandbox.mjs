import {stagedArguments,verifyStage} from "./command-stage.mjs";
import { homedir } from "node:os";
import { fileAccessPolicy } from "./file-access.mjs";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { resolveExistingTarget } from "./location-policy.mjs";
import { bwrapLifetimeLayout } from "./bwrap-status.mjs";
const fail = (code = "HOST_SANDBOX_UNAVAILABLE") => Object.assign(new Error(code), { code });

export const prepareCommandSandbox = options=>prepare(options,false);
export const prepareStagedCommand = options=>prepare(options,true);
async function prepare({ policy, cwd, command, lease, prerequisite, signal }, staged) {
  if (typeof command !== "string" || !command || command.length > 16384)
    throw fail("HOST_INPUT_INVALID");
  lease.assertCurrent();
  const receipt = await prerequisite({ signal });
  lease.assertCurrent();
  await receipt.revalidate(signal);
  // Full Access is established by the live host executor, never by tool arguments.
  // Apply ordinary path restrictions to cwd, but do not require folder inclusion.
  const resolveCwd=async()=>staged
    ? await verifyStage(cwd)
    : resolveExistingTarget(fileAccessPolicy(policy),cwd??"~");
  const target=await resolveCwd();
  if (!target.stat.isDirectory()) throw fail("HOST_SCOPE_DENIED");
  const handles = [];
  try {
    const handle = await open(target.canonicalPath, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    handles.push({handle});
    const checkDirectory = async () => {
      const current = await resolveCwd();
      const stat = await handle.stat({bigint:true});
      if (current.canonicalPath !== target.canonicalPath || current.stat.dev !== stat.dev ||
          current.stat.ino !== stat.ino || target.stat.dev !== stat.dev || target.stat.ino !== stat.ino)
        throw fail("HOST_SCOPE_DENIED");
    };
    await checkDirectory();
    const layout = bwrapLifetimeLayout(handles.map(({ handle }) => handle.fd));
    const argv=staged ? stagedArguments(command) : await ordinaryArguments(policy,target,command);
    const revalidate = async (currentSignal) => {
      lease.assertCurrent();
      await receipt.revalidate(currentSignal);
      await checkDirectory();
      lease.assertCurrent();
    };
    return Object.freeze({
      executable: receipt.executable,
      argv: Object.freeze(argv),
      env: Object.freeze({ PATH: "/usr/bin:/bin", LANG: "C.UTF-8", LC_ALL: "C.UTF-8", TZ: "UTC" }),
      includedHandles: Object.freeze(handles.map(({ handle }) => handle)),
      layout,
      cwd: target.canonicalPath,
      revalidate,
      async release() {
        const closed = await Promise.allSettled(handles.map(({ handle }) => Promise.resolve().then(() => handle.close())));
        const failed = closed.filter((value) => value.status === "rejected");
        if (failed.length)
          throw new AggregateError(
            failed.map((value) => value.reason),
            "HOST_COMMAND_HANDLE_CLEANUP_FAILED",
          );
      },
    });
  } catch (error) {
    const closed = await Promise.allSettled(handles.map(({ handle }) => Promise.resolve().then(() => handle.close())));
    const failures = closed.filter(value => value.status === "rejected").map(value => value.reason);
    if (failures.length) throw Object.assign(
      new AggregateError([error, ...failures], "HOST_COMMAND_CLEANUP_DEBT", { cause: error }),
      { code: "HOST_COMMAND_CLEANUP_DEBT" },
    );
    throw error;
  }
}

async function ordinaryArguments(policy,target,command) {
    const argv = [
      "--die-with-parent",
      "--new-session",
      "--unshare-all",
      "--share-net",
      "--clearenv",
      "--setenv",
      "PATH",
      "/usr/bin:/bin",
      "--setenv",
      "LANG",
      "C.UTF-8",
      "--setenv",
      "LC_ALL",
      "C.UTF-8",
      "--setenv",
      "TMPDIR",
      "/tmp",
      "--setenv", "HOME", process.env.MIRA_WINDOWS_USER_HOME || homedir(),
      // Keep the supervised PID/session lifetime and clean environment. The
      // filesystem view now follows the account, not a list of included roots.
      "--bind", "/", "/", "--bind-fd", "3", target.canonicalPath,
      "--proc", "/proc", "--dev", "/dev",
    ];
    // Mask existing explicit exclusions as defence in depth, not a guarantee
    // against arbitrary shell code. Do not create missing mountpoints on disk.
    // A private runtime control directory can contain host capabilities
    // and temporary import grants. Full command access does not include it.
    const masks = new Set(policy.controlRoots.filter(root => root.startsWith("/run/")));
    for (const row of policy.registry.filter(entry => !entry.included)) {
      for (const path of [row.displayPath, row.canonicalPath].filter(Boolean)) {
        const mask = await realpath(path).catch(error => {
          if (error.code !== "ENOENT") throw error;
        });
        if (mask) masks.add(mask);
      }
    }
    for (const path of masks) argv.push("--tmpfs", path);
    argv.push("--chdir", target.canonicalPath, "--", "/bin/sh", "-lc", command);
    return argv;
}
