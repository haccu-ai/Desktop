# Each worker owns one existing JSON report. Publish a complete checkpoint
# before blocking work. No raw command, argument or exception in the timeline.
function Write-DesktopCheckpoint {
    param($Report, [string]$Path, [string]$Stage, [switch]$Final)
    if (!$Report.Contains('timeline')) {
        $Report['timeline'] = @()
        $Report['desktop_version'] = $null
        try {
            $productInfo = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'product.json') -Raw | ConvertFrom-Json
            if ($productInfo.displayVersion -cmatch '^v?[0-9.]+[a-z]?$') { $Report.desktop_version = $productInfo.displayVersion }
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
    if ($Report.detail) { $Report.detail += "; " }
    $Report.detail += $Report.linux.detail
    try { Write-DesktopCheckpoint $Report $Path 'linux_failure' -Final }
    catch { Write-Verbose 'Early Linux failure checkpoint unavailable' }
}
