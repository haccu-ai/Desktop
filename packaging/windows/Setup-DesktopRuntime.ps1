param(
    [string]$InstallationRoot = "",
    [switch]$LaunchWhenReady,
    [string]$OfflineRoot = ""
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version 3.0
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

if ([string]::IsNullOrWhiteSpace($InstallationRoot)) { $InstallationRoot = Join-Path $PSScriptRoot "runtime" }
$product = Get-Content -LiteralPath (Join-Path $PSScriptRoot "product.json") -Raw | ConvertFrom-Json
$productName = [string]$product.name
$displayName = "$($product.name) $($product.displayVersion)"
$resultPath = Join-Path $InstallationRoot "logs\windows-setup-report.json"
$prepareScript = Join-Path $PSScriptRoot "Prepare-DesktopRuntime.ps1"
$launchScript = Join-Path $PSScriptRoot "Launch-DesktopRuntime.ps1"
Import-Module (Join-Path $PSScriptRoot "DesktopWslRuntime.psm1") -Force

. (Join-Path $PSScriptRoot 'SetupRecovery.ps1')
. (Join-Path $PSScriptRoot 'DesktopRuntimeReports.ps1')
# Serialize preparation, retries and removal across app launches.
try { $setupLock = @{ held = Enter-DesktopRuntimeOperation Setup } }
catch { if ($_.Exception.Message -eq 'windows_application_running') { exit }; throw }
try {
    $storage = Initialize-SetupStorage -InstallationRoot $InstallationRoot
    $InstallationRoot = $storage.root
    Initialize-DesktopReports $InstallationRoot
    $stageLog = Join-Path $InstallationRoot 'logs\windows-setup-stages.json'
    $setupProduct = $storage.product
    $attempt = $storage.attempt
} catch {
    Release-SetupLock
    [void][Windows.Forms.MessageBox]::Show((Format-DesktopRuntimeUiCopy 'windowsData.ownershipFailure'), $displayName)
    exit 1
}

function Get-SetupCopy {
    param([Parameter(Mandatory = $true)][string]$Key, [System.Collections.IDictionary]$Variables = $null)
    return Format-DesktopRuntimeUiCopy -Key $Key -Variables $Variables
}

function Get-SetupFailureText($Report) {
    if ($Report) {
        if ($Report.failure_code -eq 'windows_dependency_download_failed') { return Get-SetupCopy 'windowsSetup.downloadFailed' }
        if ($Report.failure_code -in 'wsl_probe_failed','wsl_probe_timeout') { return Get-SetupCopy 'windowsSetup.checkFailed' }
        if ($Report.failure_code -in 'windows_prerequisite_enable_failed','wsl_update_required','wsl_missing','wsl_features_disabled') {
            return Get-SetupCopy 'windowsSetup.componentFailed'
        }
    }
    return Get-SetupCopy "windowsSetup.failedDetail"
}

# The shell can defer RunOnce for a minute. Race it with a limited,
# interactive logon trigger; the setup lock serialises both entry points.
$resumeTask = 'HACCU-Resume-' + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
function Set-DesktopRuntimeResume {
    $launcher = Join-Path $PSScriptRoot "HACCU.exe"
    $resumeArguments = @("/resume")
    if ($OfflineRoot -or $InstallationRoot -ne (Join-Path $PSScriptRoot "runtime")) { $resumeArguments += $InstallationRoot }
    if ($OfflineRoot) { $resumeArguments += $OfflineRoot }
    $command = '"' + $launcher + '" ' + (ConvertTo-DesktopRuntimeArgumentString $resumeArguments)
    # RunOnce commands over 260 characters are ignored by Windows; setup resumes from the app shortcut instead.
    if ($command.Length -gt 260) { Clear-DesktopRuntimeResume; return $false }
    $runOnce = "HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce"
    if (-not (Test-Path -LiteralPath $runOnce)) { New-Item -Path $runOnce -Force | Out-Null }
    New-ItemProperty -Path $runOnce -Name "LocalAIDesktopRuntimeSetup" -Value $command -PropertyType String -Force | Out-Null
    try {
        $user = [Security.Principal.WindowsIdentity]::GetCurrent()
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user.Name
        $trigger.EndBoundary = (Get-Date).AddDays(2).ToString('s')
        $principal = New-ScheduledTaskPrincipal -UserId $user.User.Value -LogonType Interactive -RunLevel Limited
        $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -DeleteExpiredTaskAfter (New-TimeSpan -Minutes 1)
        $action = New-ScheduledTaskAction -Execute $launcher -Argument (ConvertTo-DesktopRuntimeArgumentString ($resumeArguments + '/early'))
        Register-ScheduledTask -TaskName $resumeTask -Action $action -Principal $principal -Trigger $trigger -Settings $settings -Force | Out-Null
    } catch { } # Managed desktops may deny tasks. RunOnce remains armed.
    return $true
}

function Clear-DesktopRuntimeResume {
    try { Unregister-ScheduledTask -TaskName $resumeTask -Confirm:$false -ErrorAction SilentlyContinue } catch { }
    Remove-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce" -Name "LocalAIDesktopRuntimeSetup" -ErrorAction SilentlyContinue
}

[Windows.Forms.Application]::EnableVisualStyles()
$form = [Windows.Forms.Form]::new()
$form.Text = $displayName
$form.StartPosition = "CenterScreen"
$form.ClientSize = [Drawing.Size]::new(520, 210)
$form.FormBorderStyle = "FixedDialog"
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.BackColor = [Drawing.Color]::FromArgb(28, 28, 28)
$form.ForeColor = [Drawing.Color]::Gainsboro

$title = [Windows.Forms.Label]::new()
$preparingTitle = if ($env:HACCU_SETUP_RESUME -eq '1') {
    Get-SetupCopy "windowsSetup.continuing" @{ productName=$productName }
} else { Get-SetupCopy "windowsSetup.preparing" @{ productName=$displayName } }
$title.Text = $preparingTitle
$title.Font = [Drawing.Font]::new("Segoe UI", 13, [Drawing.FontStyle]::Regular)
$title.Location = [Drawing.Point]::new(24, 24)
$title.Size = [Drawing.Size]::new(470, 28)
$form.Controls.Add($title)

$status = [Windows.Forms.Label]::new()
$status.Text = Get-SetupCopy "windowsSetup.checking" @{ productName=$displayName }
$status.Font = [Drawing.Font]::new("Segoe UI", 9)
$status.Location = [Drawing.Point]::new(24, 68)
$status.Size = [Drawing.Size]::new(470, 52)
$status.UseMnemonic = $false
$status.AutoEllipsis = $true
$form.Controls.Add($status)

$progress = [Windows.Forms.ProgressBar]::new()
$progress.Style = "Marquee"
$progress.MarqueeAnimationSpeed = 28
$progress.Location = [Drawing.Point]::new(24, 122)
$progress.Size = [Drawing.Size]::new(470, 14)
$form.Controls.Add($progress)

$close = [Windows.Forms.Button]::new()
$close.Text = Get-SetupCopy "common.close"
$close.FlatStyle = "Flat"
$close.ForeColor = [Drawing.Color]::Gainsboro
$close.BackColor = [Drawing.Color]::FromArgb(48, 48, 48)
$close.Location = [Drawing.Point]::new(402, 158)
$close.Size = [Drawing.Size]::new(92, 30)
$close.Visible = $false
$close.Add_Click({ $form.Close() })
$form.Controls.Add($close)

$later = [Windows.Forms.Button]::new()
$later.Text = Get-SetupCopy "windowsSetup.later"
$later.FlatStyle = "Flat"
$later.ForeColor = [Drawing.Color]::Gainsboro
$later.BackColor = [Drawing.Color]::FromArgb(48, 48, 48)
$later.Location = [Drawing.Point]::new(302, 158)
$later.Size = [Drawing.Size]::new(92, 30)
$later.Visible = $false
$later.Add_Click({ $form.Close() })
$form.Controls.Add($later)

$restart = [Windows.Forms.Button]::new()
$restart.Text = Get-SetupCopy "windowsSetup.restartNow"
$restart.FlatStyle = "Flat"
$restart.ForeColor = [Drawing.Color]::Gainsboro
$restart.BackColor = [Drawing.Color]::FromArgb(48, 48, 48)
$restart.Location = [Drawing.Point]::new(402, 158)
$restart.Size = [Drawing.Size]::new(92, 30)
$restart.Visible = $false
$restart.Add_Click({
    Start-Process -WindowStyle Hidden -FilePath "shutdown.exe" -ArgumentList @("/r", "/t", "0") | Out-Null
    $form.Close()
})
$form.Controls.Add($restart)

$retry = [Windows.Forms.Button]::new()
$retry.Text = "Retry setup"
$retry.Location = [Drawing.Point]::new(280,158)
$retry.Size = [Drawing.Size]::new(112,30)
$remove = [Windows.Forms.Button]::new()
$remove.Text = "Remove incomplete installation"
$remove.Location = [Drawing.Point]::new(24,158)
$remove.Size = [Drawing.Size]::new(235,30)
foreach ($button in $retry,$remove) {
    $button.FlatStyle = $close.FlatStyle
    $button.ForeColor = $close.ForeColor
    $button.BackColor = $close.BackColor
    $button.Visible = $false
    $form.Controls.Add($button)
}
$retry.Add_Click({
    $retry.Visible = $remove.Visible = $close.Visible = $false
    $progress.Visible = $true
    $progress.Style = "Marquee"
    $title.Text = $preparingTitle
    $status.Text = Get-SetupCopy "windowsSetup.checking" @{ productName=$displayName }
    Start-SetupWorker
})
$remove.Add_Click({
    if ([Windows.Forms.MessageBox]::Show($form,"Remove this incomplete installation? Existing data and shared Windows features will be kept.",
        $displayName,"YesNo","Question","Button2") -ne "Yes") { return }
    $form.UseWaitCursor = $true
    try {
        $removalLock = Enter-DesktopRuntimeOperation Remove
        try { Remove-IncompleteSetup $attempt } finally { Exit-DesktopRuntimeOperation $removalLock }
        $form.Close()
    }
    catch { $status.Text = Get-SetupCopy "windowsSetup.removeFailed" }
    finally { $form.UseWaitCursor = $false }
})

# The worker only publishes stages and measured byte counts. Never estimate a percentage from time.
function Update-SetupProgress {
    param($State, $StageLine, $Stages, $Bar, $Label, $Archive)
    $parts = ([string]$StageLine).Trim() -split '\|',3
    $stage = $parts[0]
    if ($stage -eq 'windowsPrerequisite' -and $parts.Count -eq 2 -and $parts[1] -match '^[a-f0-9]{32}$') {
        foreach ($key in 'enableWsl','enablePlatform','updateWsl','installWsl') {
            $handle = $null
            try {
                if ([Threading.EventWaitHandle]::TryOpenExisting("Local\HACCU.Setup.$($parts[1]).$key", [Security.AccessControl.EventWaitHandleRights]::Synchronize, [ref]$handle)) {
                    $State.operation = $parts[1]
                    $stage = $key
                    break
                }
            } catch { } finally { if ($handle) { $handle.Dispose() } }
        }
        # Don't return to the consent prompt between commands or during exit.
        if ($stage -eq 'windowsPrerequisite' -and $State.operation -eq $parts[1]) { return }
    }
    if (!$stage -or !$Stages.PSObject.Properties[$stage]) { return }
    if ($State.stage -ne $stage) {
        $State.stage = $stage
        Write-DesktopCheckpoint $State.report $stageLog $stage
        $State.bytes = -1
        $State.idle.Restart()
        $Bar.Style = "Marquee"
    }
    $text = $Stages.PSObject.Properties[$stage].Value
    if ($stage -eq 'downloadingComponents' -and $parts.Count -eq 3 -and !$parts[2] -and $parts[1] -match '^[0-9]{1,10}$') {
        $text += "`r`n{0:N1} MB" -f ([long]$parts[1] / 1000000)
    }
    if ($stage -eq "downloadingUbuntu") {
        $received = 0L
        if ($parts.Count -gt 1 -and ($parts.Count -ne 3 -or $parts[2] -or ![long]::TryParse($parts[1],[ref]$received))) { return }
        if ($received -lt 0 -or $received -gt $Archive.bytes -or $received -lt $State.bytes) { return }
        if ($received -ne $State.bytes) { $State.bytes = $received; $State.idle.Restart() }
        if ($State.idle.Elapsed.TotalSeconds -ge 15) { $text = $Stages.waitingDownload }
        $Bar.Style = "Continuous"
        $Bar.Value = [int][Math]::Floor(100.0 * $received / $Archive.bytes)
        $info = "{0:N1} / {1:N1} MB   ({2}%)" -f ($received / 1000000),($Archive.bytes / 1000000),$Bar.Value
        $text = "$text`r`n$info"
    }
    if ($stage -eq "installingDesktop" -and $parts.Count -eq 3 -and !$parts[2] -and
        $parts[1] -cmatch '^[a-z0-9][a-z0-9.+-]{1,47}\z' -and $parts[1] -notmatch 'ubuntu|mira|^local-llm-desktop$|^dpkg-exec$|^[0-9]+$') {
        $text = "$text`r`n$($parts[1])"
    }
    $Label.Text = $text
}

$stageState = @{ stage=""; bytes=-1; operation=""; idle=[Diagnostics.Stopwatch]::new() }
$archive = (Get-DesktopRuntimeConfiguration).rootfs
$progressPath = $null
$progressStages = (Get-DesktopRuntimeUiCopy).windowsSetup.stages
$arguments = @(
    "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
    "-File", $prepareScript,
    "-InstallationRoot", $InstallationRoot,
    "-ResultPath", $resultPath,
    "-CompleteSetup"
)
if ($attempt) { $arguments += @("-AttemptId",$attempt.id,"-AttemptProduct",$attempt.product) }
if ($OfflineRoot) { $arguments += @("-OfflineRoot", $OfflineRoot) }
$startInfo = [Diagnostics.ProcessStartInfo]::new()
$startInfo.FileName = Join-Path $PSHOME "powershell.exe"
$startInfo.UseShellExecute = $false
$startInfo.CreateNoWindow = $true

$process = [Diagnostics.Process]::new()
$process.StartInfo = $startInfo

$handoff = @{ retried = $false; process = $null; windowPath = $null; windowDeadline = $null }
$timer = [Windows.Forms.Timer]::new()
$timer.Interval = 500
$timer.Add_Tick({
    if ($null -ne $handoff.process) {
        # A newer MSI owns any subsequent launch, including cold retries.
        if ($setupProduct -and $setupProduct -ne (Get-RecoveryProduct -Current)) {
            $timer.Stop()
            $form.Close()
            return
        }
        $windowReceipt = Get-Content -LiteralPath $handoff.windowPath -Raw -ErrorAction SilentlyContinue
        if (Test-SetupWindow $windowReceipt $handoff.process) {
            $timer.Stop()
            Save-SetupHandoff 'window_observed'
            $form.Close()
            return
        }
        if ($windowReceipt -ceq 'unobserved') { $windowReceipt = $null }
        # Only the setup launcher returns 75, after the failed WSL child
        # has exited and the launch guard is released. Never replay setup.
        if (!$handoff.retried -and !$windowReceipt -and $handoff.process.HasExited -and $handoff.process.ExitCode -eq 75) {
            $handoff.retried = $true
            Save-SetupHandoff 'launch_retry'
            $handoff.windowDeadline = [DateTime]::UtcNow.AddSeconds(180)
            try {
                # A late-window marker belongs to the finished launcher only.
                [IO.File]::Open($handoff.windowPath, 'Truncate', 'Write', 'None').Dispose()
                $handoff.process = [Diagnostics.Process]::Start($handoff.process.StartInfo)
                return
            } catch { } # Use the existing manual-launch recovery below.
        }
        if ($handoff.process.HasExited -or ($handoff.windowDeadline -and [DateTime]::UtcNow -ge $handoff.windowDeadline)) {
            $timer.Stop()
            if ($handoff.process.HasExited -and $handoff.process.ExitCode -eq 0) {
                Save-SetupHandoff 'launcher_completed'
                $form.Close()
                return
            }
            if ($handoff.process.HasExited) { Save-SetupHandoff 'launcher_failed' }
            else { Save-SetupHandoff 'window_timeout' }
            $progress.Visible = $false
            $title.Text = "$productName was installed"
            $status.Text = "The app window did not open. Try opening $productName from the Start menu."
            $close.Visible = $true
        }
        return
    }
    if (-not $process.HasExited) {
        $stage = Get-Content -LiteralPath $progressPath -Raw -ErrorAction SilentlyContinue
        Update-SetupProgress $stageState $stage $progressStages $progress $status $archive
        return
    }
    $timer.Stop()
    $progress.Style = "Continuous"
    $progress.Value = if ($process.ExitCode -eq 0) { 100 } else { 0 }
    $report = Get-Content -LiteralPath $resultPath -Encoding UTF8 -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json -ErrorAction SilentlyContinue
    if ($report -and (!$report.PSObject.Properties['worker_id'] -or $report.worker_id -ne $startInfo.EnvironmentVariables['HACCU_SETUP_WORKER_ID'])) { $report = $null }
    $expected = @{0='pass';1='fail';2='blocked';3='restart_required'}[$process.ExitCode]
    if (!$expected -or !$report -or !$report.PSObject.Properties['status'] -or $report.status -ne $expected) { $report = $null }
    $progressReport.status = if ($report) { $expected } else { 'interrupted' }
    $progressReport['exit_code'] = $process.ExitCode
    try { Write-DesktopCheckpoint $progressReport $stageLog 'worker_exit' -Final } catch { Write-Verbose 'Stage log unavailable' }
    if ($progressReport.status -eq 'pass') {
        Clear-DesktopRuntimeResume
        $status.Text = Get-SetupCopy "windowsSetup.ready"
        if ($LaunchWhenReady) {
            $status.Text = "Installation complete. Opening $productName..."
            $progress.Style = "Marquee"
            $progressReport['desktop_shortcut'] = Update-SetupShortcut
            Save-SetupHandoff 'launch_requested'
            $handoff.windowPath = [IO.Path]::GetTempFileName()
            $launchInfo = [Diagnostics.ProcessStartInfo]::new()
            $launchInfo.FileName = Join-Path $PSHOME "powershell.exe"
            $launchInfo.Arguments = ConvertTo-DesktopRuntimeArgumentString @("-NoLogo","-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-File",$launchScript,"-InstallationRoot",$InstallationRoot,"-SetupWindowPath",$handoff.windowPath)
            $launchInfo.UseShellExecute = $false
            $launchInfo.CreateNoWindow = $true
            try {
                # Bounds startup (120s) plus the launcher's window observation (30s).
                $handoff.windowDeadline = [DateTime]::UtcNow.AddSeconds(180)
                $handoff.process = [Diagnostics.Process]::Start($launchInfo)
                Release-SetupLock
                $timer.Start()
            } catch {
                Save-SetupHandoff 'launcher_not_started'
                Release-SetupLock
                $progress.Visible = $false
                $title.Text = "$productName was installed"
                $status.Text = "The app window did not open. Try opening $productName from the Start menu."
                $close.Visible = $true
            }
            return
        }
        Release-SetupLock
        $form.Close()
    } elseif ($progressReport.status -eq 'restart_required') {
        try { $resume = Set-DesktopRuntimeResume } catch { $resume = $false }
        $title.Text = Get-SetupCopy "windowsSetup.restartRequired"
        $status.Text = if ($resume) { Get-SetupCopy "windowsSetup.restartDetail" } else { Get-SetupCopy "windowsSetup.restartManual" }
        $later.Visible = $true
        $restart.Visible = $true
    } else {
        $retry.Visible = $true
        $remove.Visible = $null -ne $attempt
        Clear-DesktopRuntimeResume
        $title.Text = Get-SetupCopy "windowsSetup.failed" @{ productName=$displayName }
        $status.Text = if ($null -ne $report -and $report.failure_code -eq "windows_prerequisite_elevation_cancelled") {
            Get-SetupCopy "windowsSetup.permissionNeeded"
        } elseif ($null -ne $report -and $report.failure_code -eq "windows_install_space_insufficient") {
            Get-SetupCopy "windowsSetup.spaceNeeded"
        } elseif ($null -ne $report -and $report.failure_code -eq "windows_application_running") {
            Get-SetupCopy "windowsSetup.closeApplication"
        } elseif ($null -ne $report -and $report.failure_code -eq "windows_search_cleanup_pending") {
            Get-SetupCopy "windowsSetup.searchCleanupPending"
        } else {
            Get-SetupFailureText $report
        }
        $close.Visible = $true
    }
})

$headingPulse = [Windows.Forms.Timer]::new()
$headingPulse.Interval = 50
$pulseClock = [Diagnostics.Stopwatch]::new()
$headingPulse.Add_Tick({
    if ($title.Text -ne $preparingTitle) {
        $headingPulse.Stop()
        $title.ForeColor = $form.ForeColor
        return
    }
    $phase = 2 * [Math]::PI * $pulseClock.Elapsed.TotalSeconds / 3
    $weight = 0.88 + 0.12 * [Math]::Cos($phase)
    $baseColor = $form.ForeColor
    $background = $form.BackColor
    $title.ForeColor = [Drawing.Color]::FromArgb(
        [int]($background.R + ($baseColor.R - $background.R) * $weight),
        [int]($background.G + ($baseColor.G - $background.G) * $weight),
        [int]($background.B + ($baseColor.B - $background.B) * $weight)
    )
})

$form.Add_FormClosing({
    param($sender,$eventArgs)
    if ($timer.Enabled -and $null -eq $handoff.process -and -not $process.HasExited) { $eventArgs.Cancel = $true }
})
$form.Add_Shown({
    $form.Activate()
    if ($env:HACCU_SETUP_RESUME -eq '1') {
        $form.TopMost = $true
        $form.TopMost = $false
        $form.Refresh()
        Clear-DesktopRuntimeResume
    }
    if ([Windows.Forms.SystemInformation]::IsMenuAnimationEnabled) {
        $pulseClock.Start()
        $headingPulse.Start()
    }
    Start-SetupWorker
})
try {
    [void]$form.ShowDialog()
} finally {
    Release-SetupLock
    $headingPulse.Dispose()
    if ($progressPath) { Remove-Item -LiteralPath $progressPath -ErrorAction SilentlyContinue }
    if ($handoff.windowPath) { Remove-Item -LiteralPath $handoff.windowPath -ErrorAction SilentlyContinue }
    if ($handoff.process) { $handoff.process.Dispose() }
}
