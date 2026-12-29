param(
    [string]$InstallationRoot = "",
    [string]$ResultPath = "",
    [string]$ProgressPath = "",
    [switch]$CompleteSetup,
    [switch]$WaitForSetupWindow,
    [string]$AttemptId = "",
    [string]$AttemptProduct = "",
    [string]$OfflineRoot = ""
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version 3.0
if ([string]::IsNullOrWhiteSpace($InstallationRoot)) { $InstallationRoot = Join-Path $PSScriptRoot "runtime" }
if ([string]::IsNullOrWhiteSpace($ResultPath)) { $ResultPath = Join-Path $InstallationRoot "logs\windows-setup-report.json" }
$modulePath = Join-Path $PSScriptRoot "DesktopWslRuntime.psm1"
$enableScript = Join-Path $PSScriptRoot "Enable-DesktopRuntimePrerequisites.ps1"
$installScript = Join-Path $PSScriptRoot "Install-DesktopRuntime.ps1"
$prerequisiteResultPath = Join-Path $InstallationRoot "logs\windows-prerequisite-report.json"
$installResultPath = Join-Path $InstallationRoot "logs\windows-wsl-install-report.json"

. (Join-Path $PSScriptRoot 'DesktopRuntimeReports.ps1')

$result = [ordered]@{
    schema_version = 1
    worker_id = $env:HACCU_SETUP_WORKER_ID
    status = "fail"
    failure_code = $null
    detail = $null
    stage = "preflight"
    probes = @()
    prerequisite = $null
    install = $null
}

function Get-SetupReadiness {
    foreach ($attemptNumber in 1,2) {
        try {
            $state = Invoke-DesktopRuntimePreflight -InstallationRoot $InstallationRoot -SetupProbe -ProgressPath $ProgressPath
            $result.probes += $state.classification
            if ($state.classification.failure_code -notin @('wsl_probe_failed','wsl_update_required') -or $attemptNumber -eq 2) { return $state }
        } catch {
            if ($_.Exception.Message -notlike 'wsl_probe_timeout:*' -or $attemptNumber -eq 2) { throw }
            $result.probes += @{failure_code='wsl_probe_timeout';detail=$_.Exception.Message}
        }
        Write-DesktopCheckpoint $result $ResultPath 'retry_preflight'
        Start-Sleep -Milliseconds 500
    }
}

# Windows PowerShell 5.1 Start-Process strips the native shell error.
# Preserve it so an expired consent prompt is not treated as a failed update.
function Invoke-SetupElevation([Diagnostics.ProcessStartInfo]$Info) {
    $child = [Diagnostics.Process]::Start($Info)
    try {
        $child.WaitForExit()
        return $child.ExitCode
    } finally { $child.Dispose() }
}

function Invoke-GuardedPrepare {
try {
    Write-DesktopCheckpoint $result $ResultPath 'preflight'
    $configuration = Get-DesktopRuntimeConfiguration
    $OfflineRoot = Resolve-DesktopRuntimeOfflineRoot -Configuration $configuration -OfflineRoot $OfflineRoot
    $preflight = Get-SetupReadiness
    $failureCode = $preflight.classification.failure_code -as [string]

    # The feature reboot can leave a working inbox wsl.exe even though the
    # requested offline package was never installed. Finish the recorded step.
    if ($OfflineRoot -and (Test-Path -LiteralPath $prerequisiteResultPath -PathType Leaf)) {
        $prior = Get-Content -LiteralPath $prerequisiteResultPath -Encoding UTF8 -Raw | ConvertFrom-Json
        if ($prior.PSObject.Properties["offline_wsl_package_pending"] -and
            $prior.offline_wsl_package_pending -and ($preflight.classification.status -eq "pass" -or
            $failureCode -in @("wsl_missing", "wsl_update_required", "wsl_features_disabled"))) {
            $failureCode = "wsl_update_required"
        }
    }

    if ($failureCode -in @("wsl_missing", "wsl_update_required", "wsl_features_disabled")) {
        # A logon trigger is not user interaction. Keep the decision to
        # launch runas with the visible setup window, not the hidden worker.
        if ($WaitForSetupWindow) {
            Write-DesktopCheckpoint $result $ResultPath 'waiting_for_setup_window'
            [IO.File]::WriteAllText($ProgressPath, 'approvalPending')
            if ([Console]::ReadLine() -cne 'continue') {
                throw "windows_prerequisite_elevation_cancelled: Setup window closed before approval"
            }
        }
        $result.stage = "windows_prerequisite"
        Write-DesktopCheckpoint $result $ResultPath $result.stage
        New-Item -ItemType Directory -Path (Split-Path -Parent $prerequisiteResultPath) -Force | Out-Null
        $elevatedArguments = @(
            "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", $enableScript,
            "-RequestedFailureCode", $failureCode,
            "-ResultPath", $prerequisiteResultPath,
            "-ModulePath", $modulePath
        )
        $progressId = [guid]::NewGuid().ToString("N")
        if ($ProgressPath) {
            [IO.File]::WriteAllText($ProgressPath, "windowsPrerequisite|$progressId")
        }
        $elevatedArguments += @("-ProgressId", $progressId)
        if ($OfflineRoot) { $elevatedArguments += @("-OfflineRoot", $OfflineRoot) }
        $info = [Diagnostics.ProcessStartInfo]::new()
        $info.FileName = Join-Path $PSHOME 'powershell.exe'
        $info.UseShellExecute = $true
        $info.Verb = 'runas'
        $info.WindowStyle = 'Hidden'
        $info.Arguments = ConvertTo-DesktopRuntimeArgumentString $elevatedArguments
        try {
            $helperExit = Invoke-SetupElevation $info
        } catch {
            $nativeError = $null
            for ($inner = $_.Exception; $null -ne $inner -and $null -eq $nativeError; $inner = $inner.InnerException) {
                if ($inner -is [System.ComponentModel.Win32Exception]) { $nativeError = $inner.NativeErrorCode }
            }
            $result['elevation_error'] = $nativeError
            $result['elevation_error_type'] = $_.Exception.GetType().FullName
            if ($nativeError -in 1223,1460) {
                throw "windows_prerequisite_elevation_cancelled: Administrator approval was not granted"
            }
            throw "windows_prerequisite_enable_failed: Windows could not enable WSL2"
        }
        $result.prerequisite = Get-Content -LiteralPath $prerequisiteResultPath -Encoding UTF8 -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json -ErrorAction SilentlyContinue
        if ($result.prerequisite -and (!$result.prerequisite.PSObject.Properties['progress_id'] -or $result.prerequisite.progress_id -ne $progressId)) {
            $result.prerequisite = $null
        }
        if (!$result.prerequisite) {
            $fallback = [ordered]@{progress_id=$progressId; exit_code=$helperExit; detail='Windows could not enable WSL2'}
            $fallback['status'] = switch ($helperExit) { 0 {'pass'} 3 {'restart_required'} default {'fail'} }
            if ($fallback.status -ne 'fail') { $fallback.detail = $null }
            if ($OfflineRoot) { $fallback['offline_wsl_package_pending'] = $helperExit -ne 0 }
            Write-DesktopCheckpoint $fallback $prerequisiteResultPath 'prerequisite_exit' -Final
            $result["prerequisite_exit_code"] = $helperExit
        }
        if ($helperExit -eq 3) {
            $result.status = "restart_required"
            $result.failure_code = "wsl_reboot_required"
            $result.detail = "Restart Windows to finish enabling WSL2"
            Write-DesktopCheckpoint $result $ResultPath 'prepare_result' -Final
            exit 3
        }
        $onlineUpdate = !$OfflineRoot -and $failureCode -eq 'wsl_update_required'
        if ($helperExit -eq 0 -or $onlineUpdate) {
            Write-DesktopCheckpoint $result $ResultPath 'verify_prerequisite'
            $preflight = Get-SetupReadiness
        }
        if ($helperExit -ne 0 -and (!$onlineUpdate -or ($preflight.classification.status -ne 'pass' -and $preflight.classification.failure_code -ne 'wsl_reboot_required'))) {
            $detail = if ($null -ne $result.prerequisite) { $result.prerequisite.detail -as [string] } else { "Windows could not enable WSL2" }
            throw "windows_prerequisite_enable_failed: $($detail -replace '^windows_prerequisite_enable_failed: ', '')"
        }
        $failureCode = $preflight.classification.failure_code -as [string]
    }

    if ($failureCode -eq "wsl_reboot_required") {
        $result.status = "restart_required"
        $result.failure_code = $failureCode
        $result.detail = "Restart Windows to finish enabling WSL2"
        Write-DesktopCheckpoint $result $ResultPath 'prepare_result' -Final
        exit 3
    }
    if ($preflight.classification.status -ne "pass") {
        throw "$failureCode`: $($preflight.classification.detail)"
    }

    $result.stage = "linux_runtime"
    # A child can exit before writing its report. Never reuse an older result.
    $installId = [guid]::NewGuid().ToString('N')
    $result['install_worker_id'] = $installId
    Write-DesktopCheckpoint $result $ResultPath $result.stage
    $installArguments = @(
        "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", $installScript,
        "-ModulePath", $modulePath,
        "-InstallationRoot", $InstallationRoot,
        "-WorkerId", $installId,
        "-ResultPath", $installResultPath
    )
    if ($OfflineRoot) { $installArguments += @("-OfflineRoot", $OfflineRoot) }
    if ($ProgressPath) { $installArguments += @("-ProgressPath", $ProgressPath) }
    $installProcess = Invoke-DesktopRuntimeNativeCommand -FilePath (Join-Path $PSHOME "powershell.exe") -Arguments $installArguments
    $result.install = Get-Content -LiteralPath $installResultPath -Encoding UTF8 -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json -ErrorAction SilentlyContinue
    if ($result.install -and (!$result.install.PSObject.Properties["worker_id"] -or $result.install.worker_id -cne $installId)) { $result.install = $null }
    if ($installProcess.exit_code -ne 0 -or $null -eq $result.install -or $result.install.status -ne "pass") {
        $installCode = if ($null -ne $result.install -and $result.install.failure_code) { $result.install.failure_code -as [string] } else { "windows_wsl_install_failed" }
        $installDetail = if ($null -ne $result.install -and $result.install.detail) { $result.install.detail -as [string] } else { "The private Linux runtime could not be prepared" }
        throw "$installCode`: $installDetail"
    }
    # Final marker reads can start a cold guest. Keep them on this worker,
    # under both setup and preparation locks, not on the WinForms timer.
    if ($CompleteSetup) {
        Write-DesktopCheckpoint $result $ResultPath 'ownership'
        . (Join-Path $PSScriptRoot 'SetupRecovery.ps1')
        $attempt = if ($AttemptId) { @{id=$AttemptId; product=$AttemptProduct} }
        if (!(Complete-SetupAttempt $attempt)) { throw "windows_setup_failed: Setup ownership verification failed" }
    }
    $result.status = "pass"
    $result.detail = "The private Linux runtime is ready"
} catch {
    $result.detail = $_.Exception.Message
    if ($null -ne (Get-Command Protect-DesktopRuntimeLogText -ErrorAction SilentlyContinue)) {
        $result.detail = Protect-DesktopRuntimeLogText $result.detail
    }
    if ($result.detail -match '^([a-z0-9_]+):') { $result.failure_code = $Matches[1] }
    else { $result.failure_code = "windows_setup_failed" }
    if ($result.failure_code -match '^(wsl_)') { $result.status = "blocked" }
} finally {
    if ($ProgressPath) { Remove-Item -LiteralPath $ProgressPath -ErrorAction SilentlyContinue }
}

Write-DesktopCheckpoint $result $ResultPath 'prepare_result' -Final
if ($result.status -eq "pass") { exit 0 }
if ($result.status -eq "restart_required") { exit 3 }
if ($result.status -eq "blocked") { exit 2 }
exit 1
}

# A refused root must not even receive a failure log.
$operation = $null
$phase = 'prepare_module'
try {
    Import-Module -Name $modulePath -Force
    $phase = 'prepare_lock'
    $operation = Enter-DesktopRuntimeOperation Prepare
    $phase = 'prepare_storage'
    $InstallationRoot = Get-DesktopRuntimeStorageRoot $InstallationRoot
    $phase = 'prepare_reports'
    Initialize-DesktopReports $InstallationRoot
    $phase = 'prepare_worker'
    Invoke-GuardedPrepare
} catch {
    if ($env:HACCU_SETUP_WORKER_ID -notmatch '^[a-f0-9]{32}$') { throw }
    $code = Write-DesktopSetupFault $_ $phase
    if ($phase -eq 'prepare_storage' -and $code -in 'windows_runtime_storage_unsafe','windows_setup_first_receipt_incomplete') { exit 4 }
    if ($phase -eq 'prepare_lock' -and $code -eq 'windows_application_running') { exit 5 }
    if ($phase -ne 'prepare_worker') { exit 6 }
    exit 1
} finally {
    if ($operation) { Exit-DesktopRuntimeOperation $operation }
}
