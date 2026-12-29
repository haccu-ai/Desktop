# Each worker owns one existing JSON report. Publish a complete checkpoint
# before blocking work. No raw command, argument or exception in the timeline.
function Write-DesktopCheckpoint {
    param($Report, [string]$Path, [string]$Stage, [switch]$Final)
    if (!$Report.Contains('timeline')) {
        $Report['timeline'] = @()
        $Report['desktop_version'] = $null
        try {
            $productInfo = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'product.json') -Raw | ConvertFrom-Json
            if ($productInfo.displayVersion -is [string] -and !([string]::IsNullOrWhiteSpace($productInfo.displayVersion)) -and $productInfo.displayVersion.Length -le 96 -and $productInfo.displayVersion -notmatch '\p{Cc}') { $Report.desktop_version = $productInfo.displayVersion }
        } catch { } # Missing metadata must not mask the reason setup failed.
    }
    $snapshot = [ordered]@{}
    foreach ($key in $Report.Keys) { $snapshot[$key] = $Report[$key] }
    if (!$Final) { $snapshot.status = 'in_progress' }
    $event = [ordered]@{utc=[DateTime]::UtcNow.ToString('o'); stage=$Stage; status=$snapshot.status}
    $Report.timeline += $event
    $snapshot.timeline = $Report.timeline
    $partial = "$Path.partial"
    try {
        $parent = Split-Path -Parent $Path
        if ($parent) { [void][IO.Directory]::CreateDirectory($parent) }
        $json = ConvertTo-Json -InputObject $snapshot -Depth 16
        # A killed writer may leave a partial. Never truncate through an old link.
        [IO.File]::Delete($partial)
        $stream = [IO.File]::Open($partial, 'CreateNew', 'Write', 'None')
        try {
            $bytes = [Text.Encoding]::UTF8.GetBytes($json + "`n")
            $stream.Write($bytes, 0, $bytes.Length)
            $stream.Flush($true)
        } finally { $stream.Dispose() }
        if ([IO.File]::Exists($Path)) {
            [IO.File]::Replace($partial, $Path, [System.Management.Automation.Language.NullString]::Value)
        } else { [IO.File]::Move($partial, $Path) }
    } catch {
        if ($Final) { throw }
        Write-Verbose 'Intermediate checkpoint unavailable'
    }
}

# The normal report directory may not yet be trusted or writable. Record
# only fixed fields, never raw exceptions, supplied paths or credentials.
function Write-DesktopSetupFault($Failure, $Stage) {
    $cause = $Failure.Exception.GetBaseException()
    $code = if ($Failure.Exception.Message -match '^(windows_runtime_storage_unsafe|windows_setup_first_receipt_incomplete|windows_application_running)\b') {
        $Matches[1]
    } else { 'windows_setup_failed' }
    try {
        $id = $env:HACCU_SETUP_WORKER_ID
        if ($id -notmatch '^[a-f0-9]{32}$') { $id = $null }
        $entry = @{ status='fail'; worker_id=$id; failure_code=$code
                    exception=$cause.GetType().Name; hresult=$cause.HResult; line=$Failure.InvocationInfo.ScriptLineNumber }
        $file = 'HACCU-setup-' + [guid]::NewGuid().ToString('N') + '.json'
        Write-DesktopCheckpoint $entry (Join-Path ([IO.Path]::GetTempPath()) $file) $Stage -Final
    } catch { Write-Verbose 'Setup initialization log unavailable' }
    return $code
}

# Call only after the existing storage-owner check. Limit access before the
# first checkpoint, including on machines where installation never finishes.
function Initialize-DesktopReports($Root) {
    $logs = Join-Path $Root 'logs'
    [void][IO.Directory]::CreateDirectory($logs)
    Protect-DesktopRuntimePrivateDirectory $logs
}

function Sync-DesktopLaunchFailure($Trace, $Report, $Path) {
    if (!$Trace -or !$Trace.state.failure -or $Report.linux.Contains('failure')) { return }
    $failure = $Trace.state.failure
    $Report.status = 'fail'
    if (!$Report.failure_code) {
        $Report.failure_code = switch ($failure.stage) {
            'shutdown' { 'windows_wsl_application_stop_failed' }
            'running' { 'windows_wsl_application_exit_failed' }
            default { 'windows_wsl_application_start_failed' }
        }
        $Report.detail = $null
    }
    $Report.linux.status = 'fail'
    $Report.linux['failure'] = $failure
    $Report.linux.detail = "Failed during $($failure.stage): $($failure.codes -join ', ')"
    $browser = @($failure.codes | Where-Object { $_ -cmatch '^MIRA_BROWSER_(?:EXIT_[0-9]+|SIG[A-Z]+|[A-Z_]+)$' } |
        ForEach-Object { ($_ -creplace '^MIRA_BROWSER_', '').Replace('_',' ').ToLowerInvariant() })
    if ($browser.Count) { $Report.linux.detail += "; Browser: " + ($browser -join "; ") }
    if ($Report.detail) { $Report.detail += "; " }
    $Report.detail += $Report.linux.detail
    try { Write-DesktopCheckpoint $Report $Path 'linux_failure' -Final }
    catch { Write-Verbose 'Early Linux failure checkpoint unavailable' }
}

# Read-only, optional process counters scoped to the active elevation.
function Get-DesktopUpdaterActivity($Operation, $Stages) {
    $map = $view = $null
    try {
        $map = [IO.MemoryMappedFiles.MemoryMappedFile]::OpenExisting("Local\HACCU.Setup.$Operation.IO", [IO.MemoryMappedFiles.MemoryMappedFileRights]::Read)
        $view = $map.CreateViewAccessor(0, 16, [IO.MemoryMappedFiles.MemoryMappedFileAccess]::Read)
        $read = $view.ReadInt64(0)
        $written = $view.ReadInt64(8)
        if ($read -gt 0 -or $written -gt 0) {
            return "`r`n" + $Stages.activity.Replace('{read}', ($read / 1000000).ToString('N1')).Replace('{written}', ($written / 1000000).ToString('N1'))
        }
    } catch { } finally {
        if ($view) { $view.Dispose() }
        if ($map) { $map.Dispose() }
    }
}

function Get-DesktopStageText($stage, $Stages, $parts, $State) {
    $text = $Stages.PSObject.Properties[$stage].Value
    if ($stage -in 'updateWsl','installWsl' -and $parts[0] -eq 'windowsPrerequisite') {
        $text += Get-DesktopUpdaterActivity $State.operation $Stages
    }
    if ($stage -eq 'downloadingComponents' -and $parts.Count -eq 3 -and !$parts[2] -and $parts[1] -match '^[0-9]{1,10}$') {
        $text += "`r`n{0:N1} MB" -f ([long]$parts[1] / 1000000)
    }
    return $text
}

function Set-DesktopExitEvidence($Report, $Child, $Trace) {
    $Report.linux['exit_code'] = $Child.ExitCode
    $Report.linux['closing_observed'] = [bool]($Trace -and $Trace.state.closing)
}
