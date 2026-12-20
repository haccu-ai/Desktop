import { fileAccessPolicy } from "./file-access.mjs";
import { listHost, readHost, writeHost } from "./confined-io.mjs";
import { prepareCommandSandbox } from "./command-sandbox.mjs";
import { executeHostCommand } from "./command-operation.mjs";

const err = (code, status = 403) => Object.assign(new Error(code), { code, status });

// This is deliberately orchestration only.  The Host factory retains every policy,
// effect, access, registry and command-owner identity that it constructed.
export function createHostExecutor({
  initialize,
  resolveHostRun,
  readAccess,
  policyFor,
  effects,
  commandOwner,
  runHostCommand,
  verifyCommandPrerequisite,
} = {}) {
  return async function execute(runReference, request, signal) {
    await initialize();
    const run = await resolveHostRun(runReference);
    const { kind, args = {} } = request ?? {};
    const captured = readAccess(run.conversationId);
    const lease = effects.begin({ kind, run, signal }); // R04-L: the public kind is exactly list|read|write|run
    const assertCurrent = () => {
      readAccess(run.conversationId);
      lease.assertCurrent();
      run.assertCurrent?.();
    };
    let released = false;
    let transferred = false;
    const release = async () => {
      released = true;
      return lease.release();
    };
    try {
      assertCurrent();
      if (!["list","read","write","run"].includes(kind)) throw err("HOST_SCOPE_DENIED");
      const base = await policyFor(run.conversationId);
      assertCurrent();
      if (
        captured.mode === "chat" ||
        (captured.mode === "ask" && !["list", "read", "write"].includes(kind))
      ) {
        throw err("HOST_SCOPE_DENIED");
      }
      const policy = kind === "run" ? base : fileAccessPolicy(base);
      if (kind === "list") {
        const result = await listHost({ policy, path: args.path, lease });
        await release();
        return result;
      }
      if (kind === "read") {
        const result = await readHost({ policy, path: args.path, maxBytes: args.maxBytes, offset: args.offset, limit: args.limit, lease });
        await release();
        return result;
      }
      if (kind === "write") {
        if (!["full", "ask"].includes(captured.mode)) throw err("HOST_SCOPE_DENIED");
        const result = await writeHost({
          policy,
          path: args.path,
          content: args.content,
          overwrite: args.overwrite,
          lease,
        });
        await release();
        return result;
      }
      if (kind === "run" && captured.mode === "full") {
        const sandbox = await prepareCommandSandbox({
          policy,
          cwd: args.cwd,
          command: args.command,
          lease,
          prerequisite: verifyCommandPrerequisite,
          signal: lease.signal,
        });
        // The command owner takes every successfully prepared resource from
        // function entry, including cancellation before runner admission.
        transferred = true;
        return await executeHostCommand({
          sandbox,
          lease,
          commandCapabilities: commandOwner,
          runHostCommand,
          timeoutSeconds: args.timeoutSeconds,
        });
      }
      throw err("HOST_SCOPE_DENIED");
    } catch (error) {
      if (!released && !transferred) {
        if (error?.code === "HOST_COMMAND_CLEANUP_DEBT" ||
          (kind === "read" && error?.code === "MIRA_HOST_READ_CLEANUP_FAILED")) lease.markDebt(error);
        else await release();
      }
      throw error;
    }
  };
}
