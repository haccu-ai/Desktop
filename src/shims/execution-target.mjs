import { runtime } from "../lib/runtime-target.mjs";

// Execution records describe the ABI running the auxiliary, not the outer desktop.
// Reject a record from another ABI rather than accepting either architecture.
export const executionTarget = Object.freeze({ platform: "linux", arch: runtime.arch });
export const matchesExecutionTarget = value => value?.platform === executionTarget.platform && value.arch === executionTarget.arch;
export const executionClassKeys = Object.freeze(["platform", "arch", "backend", "argvTemplateDigest", "minimumContext", "maximumContext", "capacityRule"]);
