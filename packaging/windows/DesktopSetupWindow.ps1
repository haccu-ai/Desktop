function Set-DesktopSetupBrand($Window) {
    # Setup runs in its own PowerShell process. Give its taskbar group a
    # distinct identity before Windows sees the first window, including resume.
    try {
        Add-Type -Namespace Haccu -Name SetupTaskbar -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("shell32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, ExactSpelling = true)]
public static extern int SetCurrentProcessExplicitAppUserModelID(string appID);
'@
        [void][Haccu.SetupTaskbar]::SetCurrentProcessExplicitAppUserModelID('Haccu.Desktop.Setup')
    } catch { } # A restricted PowerShell host may not allow Add-Type.
    try {
        $path = Get-DesktopRuntimeBrandIcon
        if ($path) { $Window.Icon = [Drawing.Icon]::new($path) }
    } catch { } # Branding must not prevent setup.
}

function Show-SetupWindow($Window) {
    # Explorer can regain the foreground after MSI or Windows consent.
    # Raise once at the handoff, never pin setup above the user's work.
    $previous = $Window.TopMost
    try {
        $Window.TopMost = $true
        $Window.Activate()
    } finally { $Window.TopMost = $previous }
}

# The worker only publishes stages and measured byte counts. Never estimate a percentage from time.
function Update-SetupProgress {
    param($State, $StageLine, $Stages, $Bar, $Label, $Archive, $Window)
    $parts = ([string]$StageLine).Trim() -split '\|',3
    $stage = $parts[0]
    if ($stage -eq 'windowsPrerequisite' -and $parts.Count -eq 2 -and $parts[1] -match '^[a-f0-9]{32}$') {
        foreach ($key in 'enableWsl','enablePlatform','updateWsl','installWsl') {
            $handle = $null
            try {
                if ([Threading.EventWaitHandle]::TryOpenExisting("Local\HACCU.Setup.$($parts[1]).$key", [Security.AccessControl.EventWaitHandleRights]::Synchronize, [ref]$handle)) {
                    if ($State.operation -ne $parts[1]) {
                        $State.operation = $parts[1]
                        if ($Window) { Show-SetupWindow $Window }
                    }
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
    $text = Get-DesktopStageText $stage $Stages $parts $State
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
