import { encodedRequest, decodeNativeResult } from "./native-files.mjs";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { stat } from "node:fs/promises";

const fail = code => Object.assign(new Error(code), { code });
const inputPickerMaxCount = 100;
const inputPickerMaxLength = 4096;
const decodeInputPickerResult = (bytes, operationId) => {
  let value;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw fail("MIRA_NATIVE_DIALOG_INVALID");
  }
  if (
    !value ||
    Object.keys(value).sort().join(",") !== "code,operationId,paths,status,version" ||
    value.version !== 1 ||
    value.operationId !== operationId ||
    value.code !== null ||
    !Array.isArray(value.paths) ||
    value.paths.length > inputPickerMaxCount ||
    !(
      (value.status === "cancelled" && !value.paths.length) ||
      (value.status === "selected" && value.paths.length)
    ) ||
    value.paths.some((path) => typeof path !== "string" || /[\0\r\n]/.test(path) || path.length > inputPickerMaxLength || !/^[A-Za-z]:[\\/]/.test(path))
  )
    throw fail("MIRA_NATIVE_DIALOG_INVALID");
  return value.paths;
};

// Resolves to absolute WSL paths of existing files (or one directory), [] on cancel.
// The caller supplies no path: the dialog is owned by the current window and starts where Windows chooses.
export function createWindowsInputPicker({ appProcess, loadWindowsDialog } = {}) {
  if (!appProcess || typeof loadWindowsDialog !== "function") throw fail("MIRA_NATIVE_FILES_DEPENDENCY_INVALID");
  const toWsl = async (path, directory, signal) => {
    let converted, info;
    try {
      converted = await appProcess.runWslPath(path, { signal });
      if (typeof converted !== "string") throw fail();
      if (!isAbsolute(converted) || /[\0\r\n]/.test(converted) || converted.length > inputPickerMaxLength) throw fail();
      info = await stat(converted);
    } catch (error) {
      signal?.throwIfAborted();
      throw fail("MIRA_INPUT_PICKER_UNMAPPED");
    }
    if (directory ? !info.isDirectory() : !info.isFile()) throw fail("MIRA_INPUT_PICKER_UNMAPPED");
    return converted;
  };
  return async ({ multiple = false, directory = false, signal } = {}) => {
    if (typeof multiple !== "boolean" || typeof directory !== "boolean" || (multiple && directory))
      throw fail("MIRA_NATIVE_DIALOG_INVALID");
    const [supervisor, dialogScript] = await loadWindowsDialog();
    const operationId = randomUUID();
    const kind = directory ? "directory" : multiple ? "open-files" : "open-file";
    const bytes = await appProcess.runWindowsUiChild({
      operationId,
      encodedCommand: encodedRequest(dialogScript, { version: 1, operationId, kind, fileName: null }),
      signal,
      supervisor,
    });
    if (directory) {
      const selected = decodeNativeResult(bytes, operationId, "ui");
      return selected.status === "cancelled" ? [] : [await toWsl(selected.path, true, signal)];
    }
    const paths = decodeInputPickerResult(bytes, operationId);
    if (!multiple && paths.length > 1) throw fail("MIRA_NATIVE_DIALOG_INVALID");
    const result = [];
    for (const path of paths) result.push(await toWsl(path, false, signal));
    return result;
  };
}
