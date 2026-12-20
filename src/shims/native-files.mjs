import { reportSite, appTargetIds } from "../lib/share-destinations.mjs";
import { copyReportFile, launchRegisteredApp, dispatchShare, uncertainDesktopError, revealSource, sourceTarget, namedAttachment, targetIds } from "./share-targets.mjs";
import { gzipSync } from "node:zlib";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";

const fail = (code = "MIRA_FILE_ACTION_STALE") => Object.assign(new Error(code), { code });
const allowedPlatform = new Set(["linux", "wsl"]);
const retainLease = Symbol("retainArtifactLease");
const normalUrl = (value) => {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw fail("MIRA_DESKTOP_URL_INVALID");
  }
  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.href.includes("\0")
  )
    throw fail("MIRA_DESKTOP_URL_INVALID");
  return parsed.href;
};
const subjectValid = (value) =>
  typeof value === "string" && value.length <= 1000 && !/[\0\r\n]/.test(value);
const absolute = (path) => typeof path === "string" && isAbsolute(path) && !path.includes("\0");
// Also used by the chat import's own Windows requests (import-desktop.mjs).
export const encodedRequest = (script, request) => {
  if (typeof script !== "string" || !script.length) throw fail("MIRA_NATIVE_DIALOG_INVALID");
  const requestBytes = Buffer.from(JSON.stringify(request), "utf8").toString("base64");
  // Suppress PowerShell module-import progress before the decoder autoloads
  // ConvertFrom-Json. The supervisor preserves both native output streams.
  const source = "$ProgressPreference = 'SilentlyContinue'; $miraRequest = ConvertFrom-Json -InputObject " +
    `([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${requestBytes}')));${script}`;
  // Keep the packaged helper within the supervisor command budget. The request
  // remains JSON data, separate from the compressed, trusted script.
  const packed = Buffer.byteLength(source, "utf16le") > 18432
    ? source.slice(0, -script.length) +
      "$stream = [IO.MemoryStream]::new([Convert]::FromBase64String('" +
      gzipSync(Buffer.from(script)).toString("base64") +
      "'));$gzip = [IO.Compression.GZipStream]::new($stream,[IO.Compression.CompressionMode]::Decompress);" +
      "& ([ScriptBlock]::Create([IO.StreamReader]::new($gzip).ReadToEnd()))"
    : source;
  const encoded = Buffer.from(packed, "utf16le").toString("base64");
  if (!encoded || encoded.length > 24576) throw fail("MIRA_NATIVE_DIALOG_INVALID");
  return encoded;
};
export const decodeNativeResult = (bytes, operationId, mode) => {
  let value;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw fail("MIRA_NATIVE_DIALOG_INVALID");
  }
  const keys =
    mode === "ui"
      ? ["version", "operationId", "status", "path", "code"]
      : ["version", "operationId", "status", "code"];
  if (
    !value ||
    Object.keys(value).sort().join(",") !== [...keys].sort().join(",") ||
    value.version !== 1 ||
    value.operationId !== operationId ||
    value.code !== null
  )
    throw fail("MIRA_NATIVE_DIALOG_INVALID");
  if (
    mode === "ui" &&
    ![
      ["selected", true],
      ["cancelled", false],
    ].some(
      ([status, selected]) =>
        value.status === status &&
        (selected
          ? typeof value.path === "string" && /^[A-Za-z]:[\\/]/.test(value.path)
          : value.path === null),
    )
  )
    throw fail("MIRA_NATIVE_DIALOG_INVALID");
  if (mode === "desktop" && !["handed-off", "cancelled"].includes(value.status))
    throw fail("MIRA_NATIVE_DIALOG_INVALID");
  return Object.freeze(value);
};
const appendCleanupError = (error, cleanup) => {
  const errors = error.cleanupErrors || [];
  errors.push(cleanup);
  Object.defineProperty(error, "cleanupErrors", {
    value: errors,
    writable: true,
    configurable: true,
  });
};
const combine = async (operation, release) => {
  let result, primary;
  try {
    result = await operation();
  } catch (error) {
    primary = error;
  }
  if (primary?.[retainLease]) throw primary;
  if (primary?.physicalSettlement instanceof Promise) {
    primary.physicalSettlement
      .then(() => release())
      .catch((cleanup) => appendCleanupError(primary, cleanup));
    throw primary;
  }
  try {
    await release();
  } catch (cleanup) {
    if (primary) throw new AggregateError([primary, cleanup], primary.message);
    throw cleanup;
  }
  if (primary) throw primary;
  return result;
};

async function chooseWindowsFile(appProcess, dialogScript, { kind, fileName = null, signal, supervisor }) {
  const operationId = randomUUID();
  const encodedCommand = encodedRequest(dialogScript, { version: 1, operationId, kind, fileName });
  const result = decodeNativeResult(
    await appProcess.runWindowsUiChild({ operationId, encodedCommand, signal, supervisor }),
    operationId,
    "ui",
  );
  if (result.status === "cancelled") return Object.freeze({ cancelled: true, path: null });
  return Object.freeze({
    cancelled: false,
    path: await appProcess.runWslPath(result.path, { signal }),
  });
}

export function createModelFileChooser({ appProcess, loadWindowsDialog }) {
  return async ({ signal, directory = false } = {}) => {
    if (!loadWindowsDialog) {
      if (!directory) return appProcess.runCycleAZenity({signal});
      const selected = await appProcess.runLinuxDirectoryChooser({signal});
      return { stdout: selected.path ?? "" };
    }
    const [supervisor, dialogScript] = await loadWindowsDialog();
    const selected = await chooseWindowsFile(appProcess, dialogScript, { kind: directory ? "directory" : "open-model", signal, supervisor });
    return { stdout: selected.path ?? "" };
  };
}

// This is a mechanics-only UI host adapter. File-action validity, artifact ownership and
// durable permissions remain in the composition-supplied owner callbacks.
export function createNativeFiles({
  appProcess,
  platform,
  dialogScript,
  desktopScript,
  loadWindowsDialog,
  loadWindowsUrlHost,
  loadWindowsShare,
  loadWindowsImportDesktop,
  writer,
  bindSelectedDestination,
  resolveDesktopArtifact,
  assertFileAction,
  extendArtifactHandoff,
} = {}) {
  if (
    !appProcess ||
    !allowedPlatform.has(platform) ||
    !writer ||
    typeof writer.write !== "function" ||
    typeof bindSelectedDestination !== "function" ||
    typeof resolveDesktopArtifact !== "function" ||
    typeof assertFileAction !== "function" ||
    (platform === "wsl" && (
      (typeof dialogScript !== "string" && typeof loadWindowsDialog !== "function") ||
      (typeof desktopScript !== "string" && typeof loadWindowsUrlHost !== "function")))
  )
    throw fail("MIRA_NATIVE_FILES_DEPENDENCY_INVALID");
  async function windowsPicker(options) {
    const [supervisor, script] = loadWindowsDialog ? await loadWindowsDialog() : [undefined, dialogScript];
    return chooseWindowsFile(appProcess, script, { ...options, supervisor });
  }
  async function chooseDirectory({ signal } = {}) {
    if (!loadWindowsDialog && platform === "linux") return appProcess.runLinuxDirectoryChooser({ signal });
    return windowsPicker({ kind: "directory", signal });
  }
  async function chooseSave({ fileName, signal } = {}) {
    if (
      typeof fileName !== "string" ||
      !fileName ||
      fileName.length > 255 ||
      /[\0\r\n\\<>:"|?*]/.test(fileName) ||
      [".", ".."].includes(fileName)
    )
      throw fail("MIRA_SAVE_CHOOSER_FILENAME_INVALID");
    if (!loadWindowsDialog && platform === "linux") return appProcess.runLinuxSaveChooser({ fileName, signal });
    return windowsPicker({ kind: "save", fileName, signal });
  }
  async function saveArtifact({ action, artifactId, fileName, signal } = {}) {
    // The owner first validates the live action/artifact pair; selection never mints authority.
    assertFileAction(action, { artifactId });
    const selected = await chooseSave({ fileName, signal });
    if (selected.cancelled) return Object.freeze({ savedAs: false });
    const bound = bindSelectedDestination(action, { artifactId, destination: selected.path });
    if (bound !== action) throw fail();
    return writer.write({ action, artifactId, destination: selected.path, signal });
  }
  async function withArtifact(action, artifactId, signal, handoff, desktopSource) {
    if (typeof extendArtifactHandoff !== "function")
      throw fail("MIRA_NATIVE_FILES_DEPENDENCY_INVALID");
    const lease = await resolveDesktopArtifact(action, { artifactId });
    if (
      !lease ||
      !Object.isFrozen(lease) ||
      Object.keys(lease).sort().join(",") !== "assertCurrent,bytes,path,release,sha256" ||
      !absolute(lease.path) ||
      !Number.isSafeInteger(lease.bytes) ||
      lease.bytes < 0 ||
      !/^[0-9a-f]{64}$/.test(lease.sha256) ||
      typeof lease.assertCurrent !== "function" ||
      typeof lease.release !== "function"
    )
      throw fail("MIRA_FILE_ACTION_STALE");
    return combine(async () => {
      lease.assertCurrent();
      const {target, host} = desktopSource
        ? await sourceTarget({ lease, signal, platform, appProcess, loadWindowsUrlHost, ...desktopSource })
        : {target: lease.path};
      signal?.throwIfAborted();
      lease.assertCurrent();
      let result, primary;
      try {
        result = await handoff(target, lease, host);
      } catch (error) {
        primary = error;
      }
      if (result?.handedOff || primary?.dispatched) {
        try {
          await extendArtifactHandoff(action, { artifactId });
        } catch (extension) {
          Object.defineProperty(extension, retainLease, { value: true });
          if (!primary) throw extension;
          appendCleanupError(primary, extension);
          Object.defineProperty(primary, retainLease, { value: true });
          throw primary;
        }
      }
      if (primary) throw primary;
      return result;
    }, lease.release);
  }
  async function desktop(kind, target, subject, signal, { script = desktopScript, supervisor } = {}) {
    const operationId = randomUUID();
    let bytes;
    try {
      bytes = await appProcess.runWindowsDesktopChild({
        operationId, kind, supervisor, signal,
        encodedCommand: encodedRequest(script, { version: 1, operationId, kind, target, subject }),
      });
    } catch (error) {
      if (error?.dispatched || error?.physicalSettlement instanceof Promise)
        throw uncertainDesktopError(error);
      throw error;
    }
    let result;
    try {
      result = decodeNativeResult(bytes, operationId, "desktop");
    } catch (error) {
      throw uncertainDesktopError(error);
    }
    if (kind !== "mail" && result.status !== "handed-off")
      throw uncertainDesktopError(fail("MIRA_DESKTOP_HANDOFF_UNCERTAIN"));
    if (kind === "mail" && !["handed-off", "cancelled"].includes(result.status))
      throw fail("MIRA_DESKTOP_HANDOFF_UNCERTAIN");
    return Object.freeze(
      result.status === "cancelled" ? { handedOff: false, cancelled: true } : { handedOff: true },
    );
  }
  async function openFile({ action, artifactId, fileName = null, signal } = {}) {
    if (action?.kind === "source-location")
      return revealSource({ action, assertFileAction, platform, appProcess, loadWindowsUrlHost, desktop });
    assertFileAction(action, { artifactId });
    return withArtifact(action, artifactId, signal, async (path, _lease, host) =>
      platform === "linux"
        ? appProcess.runLinuxOpenFile({ path, signal })
        : desktop("open-file", path, null, signal, host),
      { fileName });
  }
  async function openUrl({ action, url, signal } = {}) {
    const normalized = normalUrl(url);
    assertFileAction(action, { url: normalized });
    if (loadWindowsUrlHost) {
      const [supervisor, script] = await loadWindowsUrlHost();
      assertFileAction(action, { url: normalized });
      return desktop("open-url", normalized, null, signal, { script, supervisor });
    }
    return platform === "linux"
      ? appProcess.runLinuxOpenUrl({ url: normalized, signal })
      : desktop("open-url", normalized, null, signal);
  }
  async function mailFile({ action, artifactId, fileName = null, subject, signal } = {}) {
    if (!subjectValid(subject)) throw fail("MIRA_DESKTOP_MAIL_INVALID");
    assertFileAction(action, { artifactId });
    return withArtifact(action, artifactId, signal, async (path, lease, host) => {
      if (platform === "linux") return appProcess.runLinuxMail({ path, subject, signal });
      if (loadWindowsShare) {
        const targets = await shareTargets(signal);
        lease.assertCurrent();
        if (!targets.includes("email") && targets.includes("sheet-outlook"))
          return openSheet(path,signal,lease,true);
      }
      return desktop("mail", path, subject, signal, host);
    }, { fileName, purpose:"mail" });
  }
  async function windowsShare(request, signal, lease) {
    const operationId = randomUUID();
    const [supervisor,script] = await loadWindowsShare(request.kind);
    lease?.assertCurrent();
    const encodedCommand = encodedRequest(script,{...request,operationId});
    const invoke = () => appProcess.runWindowsUiChild({operationId,supervisor,signal,encodedCommand});
    const dispatched = request.kind === "share" || request.kind === "launch-app";
    const bytes = dispatched ? await dispatchShare(invoke) : await invoke();
    try {
      const result = JSON.parse(new TextDecoder().decode(bytes));
      if (result.operationId !== operationId) throw fail();
      return result;
    } catch (error) {
      if (dispatched) throw uncertainDesktopError(error);
      throw error;
    }
  }
  async function openSheet(path,signal,lease,requireOutlook = false) {
    const result = await windowsShare({kind:"share",destination:"sheet",path,requireOutlook},signal,lease);
    if (result.status === "chosen") return {handedOff:true};
    if (result.status === "cancelled") return {handedOff:false,cancelled:true};
    throw uncertainDesktopError(fail());
  }
  async function shareTargets(signal) {
    if (loadWindowsShare) return (await windowsShare({kind:"share-list"},signal)).targets.filter(id => targetIds.includes(id) || appTargetIds.includes(id) || ["sheet-phone","sheet-whatsapp","sheet-outlook"].includes(id));
    return [...(await appProcess.shareTargets(signal)).keys()];
  }
  async function shareFile({action,artifactId,fileName,destination,subject,signal}) {
    assertFileAction(action,{artifactId});
    const url = reportSite(destination);
    const app = appTargetIds.includes(destination);
    if (!url && !app && !targetIds.includes(destination) && !(loadWindowsShare && destination === "sheet")) throw fail();
    const send = async lease => {
      const bridge = loadWindowsShare && windowsShare;
      const prepare = action?.kind === "conversation-export" && (url || app)
        ? () => copyReportFile({lease,fileName,signal,appProcess,windowsShare:bridge}) : null;
      if (app) return launchRegisteredApp({destination,signal,lease,shareTargets,windowsShare:bridge,prepare});
      if (url) {
        // Never change a requested native handoff into a browser launch (or vice versa).
        // X is browser-first, not a fallback for a missing native handler.
        if (destination !== "web-x" || action?.kind !== "conversation-export") {
          const native = await shareTargets(signal), site = destination.slice(4);
          if (native.includes(site) || native.includes("app-" + site)) throw fail("MIRA_SHARE_UNAVAILABLE");
        }
        lease.assertCurrent();
        let host;
        if (loadWindowsUrlHost) {
          const [supervisor, script] = await loadWindowsUrlHost();
          host = {supervisor, script};
        }
        signal?.throwIfAborted();
        lease.assertCurrent();
        if (prepare) await prepare();
        return dispatchShare(() => platform === "linux"
          ? appProcess.runLinuxOpenUrl({url, signal})
          : desktop("open-url", url, null, signal, host));
      }
      const path = await namedAttachment(lease.path,fileName).catch(cause => {
        throw Object.assign(new Error("Could not prepare attachment", {cause}), {code:"MIRA_SHARE_ATTACHMENT"});
      });
      lease.assertCurrent();
      if (loadWindowsShare) {
        const target = await appProcess.runWslPathToWindows(path,{signal});
        lease.assertCurrent();
        if (destination === "sheet") return openSheet(target,signal,lease);
        const result = await windowsShare({kind:"share",destination,path:target},signal,lease);
        if (result.status === "mail") {
          const [supervisor,script] = await loadWindowsUrlHost("mail");
          lease.assertCurrent();
          return dispatchShare(() => desktop("mail",target,subject,signal,{supervisor,script}));
        }
        if (result.status !== "handed-off") throw uncertainDesktopError(fail());
        return {handedOff:true};
      }
      const recipient = (await appProcess.shareTargets(signal)).get(destination);
      lease.assertCurrent();
      if (recipient?.mail) return dispatchShare(() => appProcess.runLinuxMail({path,subject,signal}));
      if (recipient?.desktop) return dispatchShare(() => appProcess.sendDocument(recipient.desktop,path,signal), true);
      throw Object.assign(new Error("This app is no longer available to receive the document."), {code:"MIRA_SHARE_UNAVAILABLE"});
    };
    // A lease release/extension may fail after an app accepted the document.
    // Do not offer that recipient for retry as if dispatch never happened.
    let dispatched = false;
    try {
      return await withArtifact(action, artifactId, signal, async (_target, lease) => {
        try {
          const result = await send(lease);
          if (!result?.handedOff && !result?.cancelled) throw uncertainDesktopError(fail());
          dispatched = result?.handedOff;
          return result;
        } catch (error) {
          dispatched = error?.dispatched;
          throw error;
        }
      });
    } catch (error) {
      if (dispatched && !error?.dispatched) throw uncertainDesktopError(error);
      throw error;
    }
  }
  async function listWindowsPrograms({signal,requiredNames=[]}) {
    const [supervisor]=await loadWindowsImportDesktop();
    const operationId=randomUUID();
    const script=`$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$seenSelf = $false
$owned = foreach ($process in Get-CimInstance -ClassName Win32_Process -Property Name,ProcessId) {
  $name = $process.Name -replace '[.]exe$', ''
  if ($miraRequest.requiredNames.Count -and $process.ProcessId -ne $PID -and $miraRequest.requiredNames -notcontains $name) { continue }
  $owner = $null
  try { $owner = Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid }
  catch { $owner = $null }
  if ($null -eq $owner -or $owner.ReturnValue -ne 0 -or !$owner.Sid) {
    # Protected processes can be unreadable. Never infer that the target app is closed.
    if ($miraRequest.requiredNames -contains $name) { throw 'MIRA_NATIVE_DIALOG_INVALID' }
    continue
  }
  if ($owner.Sid -eq $sid) {
    if ($process.ProcessId -eq $PID) { $seenSelf = $true }
    $name
  }
}
if (!$seenSelf) { throw 'MIRA_NATIVE_DIALOG_INVALID' }
$programs = @($owned | Sort-Object -Unique)
@{operationId=$miraRequest.operationId;programs=$programs} | ConvertTo-Json -Compress
`;
    const bytes=await appProcess.runWindowsUiChild({operationId,supervisor,signal,encodedCommand:encodedRequest(script,{operationId,requiredNames})});
    const reply=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
    if(reply.operationId!==operationId||!Array.isArray(reply.programs)||reply.programs.some(name=>typeof name!=="string")) throw fail();
    return reply.programs;
  }
  return Object.freeze({ ...(loadWindowsImportDesktop?{listWindowsPrograms}:{}), shareTargets, shareFile, chooseDirectory, chooseSave, saveArtifact, openFile, openUrl, mailFile });
}
