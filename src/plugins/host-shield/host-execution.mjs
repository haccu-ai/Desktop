import {workspaceFiles} from "./workspace-files.mjs";
import { fileAccessPolicy } from "./file-access.mjs";
import { listHost, readHost, writeHost } from "./confined-io.mjs";
import {stageCommand} from "./command-stage.mjs";
import { prepareCommandSandbox, prepareStagedCommand } from "./command-sandbox.mjs";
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

// Private entry for a managed, already admitted operation. The caller passes
// a live reference, never a browser-supplied conversation ID or host path.
export function createWorkspaceExecutor({initialize,resolveHostRun,readAccess,policyFor,effects,workspace,dataRoot,commandOwner,runHostCommand,verifyCommandPrerequisite}) {
  return async function executeWorkspace(ref,request,signal,onOutput) {
    await initialize();
    const run=await resolveHostRun(ref);
    run.assertCurrent();
    if(!workspace)throw err("HOST_SCOPE_DENIED");
    return workspace(run.conversationId,request,async(locationId,kind,action)=>{
      run.assertCurrent();
      const lease=effects.begin({kind,run,signal});
      try {
        const files=await scopedFiles(lease,locationId,policyFor,readAccess);
        if(kind!=="run")return await action(files);
        const stage=(inputs,command,timeoutSeconds,apply)=>stageCommand({dataRoot,files,inputs,apply,lease:{
          assertCurrent:()=>lease.assertCurrent(),
          trackCleanup:pending=>run.trackEffect(pending.catch(error=>run.markCleanupDebt(error)))
        },execute:async (cwd,trackRelease)=>{
          lease.assertCurrent();
          const child=effects.begin({kind:"run",run,signal:lease.signal});
          trackRelease(child.released);
          let sandbox;
          try{
            sandbox=await prepareStagedCommand({cwd,command,lease:child,signal:child.signal,
              prerequisite:verifyCommandPrerequisite});
          }catch(error){
            if(error.code==="HOST_COMMAND_CLEANUP_DEBT")child.markDebt(error);
            else await child.release();
            throw error;
          }
          return executeHostCommand({sandbox,lease:child,onOutput,commandCapabilities:commandOwner,runHostCommand,timeoutSeconds});
        }});
        return await action({...files,stage});
      } finally {await lease.release();}
    });
  };
}

async function scopedFiles(lease,locationId,policyFor,readAccess){
  lease.assertCurrent();
  const policy=await policyFor(lease.conversationId);
  lease.assertCurrent();
  if(policy.mode!=="full" || readAccess(lease.conversationId).mode!==policy.mode)
    throw err("HOST_SCOPE_DENIED");
  const files=await workspaceFiles(policy,locationId,lease);
  lease.assertCurrent();
  return files;
}

// No agent impersonation, command launch, delegation or path grants from
// the editor. Only the live link decides the location used by this request.
export function createWorkspaceEditor({registerEditor,initialize,assertUiAction,workspace,effects,policyFor,readAccess}){
  return async (ref,subject)=>{
    const signal=assertUiAction(ref,"workspace_editor",subject);
    if(!(signal instanceof AbortSignal) || !workspace ||
       !["list","read","history","save","undo","recover","commandStatus"].includes(subject.kind))throw err("HOST_SCOPE_DENIED");
    await initialize();
    const {conversationId}=subject;
    return workspace(conversationId,subject,async(locationId,kind,action)=>{
      signal.throwIfAborted();
      registerEditor(conversationId);
      const lease=effects.beginEditor(conversationId,kind,signal);
      try{
        const files=await scopedFiles(lease,locationId,policyFor,readAccess);
        return await action(files);
      }finally{await lease.release()}
    });
  };
}
