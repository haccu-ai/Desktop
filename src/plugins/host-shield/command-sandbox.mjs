import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { resolveExistingTarget } from "./location-policy.mjs";
import { bwrapLifetimeLayout } from "./bwrap-status.mjs";
const fail = (code = "HOST_SANDBOX_UNAVAILABLE") => Object.assign(new Error(code), { code });

export async function prepareCommandSandbox({ policy, cwd, command, lease, prerequisite, signal }) {
  if (typeof command !== "string" || !command || command.length > 16384)
    throw fail("HOST_INPUT_INVALID");
  lease.assertCurrent();
  const receipt = await prerequisite({ signal });
  lease.assertCurrent();
  await receipt.revalidate(signal);
  const target = await resolveExistingTarget(policy, cwd);
  if (!target.stat.isDirectory()) throw fail("HOST_SCOPE_DENIED");
  const included = policy.registry.filter((row) => row.included && row.status === "available");
  const handles = [];
  try {
    for (const row of included) {
      const root = await resolveExistingTarget(policy, row.canonicalPath ?? row.displayPath);
      if (!root.stat.isDirectory()) continue;
      handles.push(
        Object.freeze({
          handle: await open(
            root.canonicalPath,
            constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
          ),
          path: root.canonicalPath,
          stat: root.stat,
        }),
      );
    }
    if (!handles.length) throw fail("HOST_SCOPE_DENIED");
    const layout = bwrapLifetimeLayout(handles.map(({ handle }) => handle.fd));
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
      "--tmpfs",
      "/",
      "--ro-bind",
      "/usr",
      "/usr",
      // Supported Ubuntu/Mint/WSL systems use a merged /usr. The empty
      // sandbox root must retain the shell and dynamic-loader aliases.
      "--symlink", "usr/bin", "/bin",
      "--symlink", "usr/lib", "/lib",
      "--symlink", "usr/lib64", "/lib64",
      "--proc",
      "/proc",
      "--dev",
      "/dev",
      "--tmpfs",
      "/tmp",
    ];
    // Node duplicates included handles into child descriptors starting at 3;
    // status/lifetime options are added once by the sole process runner.
    for (const [index, { path }] of handles.entries()) argv.push("--bind-fd", String(index + 3), path);
    for (const row of policy.registry.filter((entry) => !entry.included))
      for (const alias of [row.displayPath, row.canonicalPath].filter(Boolean))
        argv.push("--tmpfs", alias);
    argv.push("--chdir", target.canonicalPath, "--", "/bin/sh", "-lc", command);
    const revalidate = async (currentSignal) => {
      lease.assertCurrent();
      await receipt.revalidate(currentSignal);
      const current = await resolveExistingTarget(policy, cwd);
      if (current.canonicalPath !== target.canonicalPath) throw fail("HOST_SCOPE_DENIED");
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
