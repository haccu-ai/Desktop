param(
    [string]$InstallationRoot = "",
    [string]$ResultPath = "",
    [switch]$InstallerReset
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version 3.0
$utf8NoBom = [Text.UTF8Encoding]::new($false)
if ([string]::IsNullOrWhiteSpace($InstallationRoot)) { $InstallationRoot = Join-Path $PSScriptRoot "runtime" }
if ([string]::IsNullOrWhiteSpace($ResultPath)) { $ResultPath = Join-Path $PSScriptRoot "data-removal-report.json" }
$modulePath = Join-Path $PSScriptRoot "DesktopWslRuntime.psm1"
$productPath = Join-Path $PSScriptRoot "product.json"
$result = [ordered]@{ schema_version=1; status="fail"; failure_code=$null; detail=$null; distro_removed=$false; runtime_root_removed=$false }
$distroRemoved = $false
$applicationRunning = $false
$interactive = -not $InstallerReset
$displayName = "Application"
$progressForm = $null
$admission = $null
$operation = $null
$reportAllowed = $false

function Write-RemovalResult {
    if (!$reportAllowed) { return }
    $parent = Split-Path -Parent $ResultPath
    if (-not [string]::IsNullOrWhiteSpace($parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
    [IO.File]::WriteAllText($ResultPath, (([pscustomobject]$result | ConvertTo-Json -Depth 8) + "`n"), $utf8NoBom)
}

function Show-RemovalConfirmation {
    param([string]$DisplayName)

    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    [Windows.Forms.Application]::EnableVisualStyles()
    $form = [Windows.Forms.Form]::new()
    $form.Text = Format-DesktopRuntimeUiCopy "windowsData.title" @{ productName=$DisplayName }
    $form.TopMost = [bool]$InstallerReset
    $form.StartPosition = "CenterScreen"
    $form.ClientSize = [Drawing.Size]::new(520, 250)
    $form.FormBorderStyle = "FixedDialog"
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.BackColor = [Drawing.Color]::FromArgb(28, 28, 28)
    $form.ForeColor = [Drawing.Color]::Gainsboro

    $warning = [Windows.Forms.Label]::new()
    $warning.Text = if ($InstallerReset) {
        if ([string]::IsNullOrWhiteSpace($configuration.installerResetWarning)) { throw 'windows_ui_copy_missing_key' }
        $configuration.installerResetWarning
    } else { Format-DesktopRuntimeUiCopy "windowsData.warning" @{ productName=$DisplayName } }
    $warning.Font = [Drawing.Font]::new("Segoe UI", 10)
    $warning.Location = [Drawing.Point]::new(24, 24)
    $warning.Size = [Drawing.Size]::new(470, 88)
    $form.Controls.Add($warning)

    $acknowledge = [Windows.Forms.CheckBox]::new()
    $acknowledge.Text = Format-DesktopRuntimeUiCopy "windowsData.confirm"
    $acknowledge.Font = [Drawing.Font]::new("Segoe UI", 9)
    $acknowledge.Location = [Drawing.Point]::new(24, 124)
    $acknowledge.Size = [Drawing.Size]::new(470, 34)
    $form.Controls.Add($acknowledge)

    $cancel = [Windows.Forms.Button]::new()
    $cancel.Text = Format-DesktopRuntimeUiCopy "common.cancel"
    $cancel.FlatStyle = "Flat"
    $cancel.ForeColor = [Drawing.Color]::Gainsboro
    $cancel.BackColor = [Drawing.Color]::FromArgb(48, 48, 48)
    $cancel.Location = [Drawing.Point]::new(302, 194)
    $cancel.Size = [Drawing.Size]::new(92, 30)
    $cancel.DialogResult = [Windows.Forms.DialogResult]::Cancel
    $form.Controls.Add($cancel)

    $remove = [Windows.Forms.Button]::new()
    $remove.Text = Format-DesktopRuntimeUiCopy "windowsData.remove"
    $remove.FlatStyle = "Flat"
    $remove.ForeColor = [Drawing.Color]::Gainsboro
    $remove.BackColor = [Drawing.Color]::FromArgb(48, 48, 48)
    $remove.Location = [Drawing.Point]::new(402, 194)
    $remove.Size = [Drawing.Size]::new(92, 30)
    $remove.Enabled = $false
    $remove.DialogResult = [Windows.Forms.DialogResult]::OK
    $form.Controls.Add($remove)
    $acknowledge.Add_CheckedChanged({ $remove.Enabled = $acknowledge.Checked })
    if ($InstallerReset) {
        $remove.Text = "Start new installation"
        $remove.SetBounds(320,194,174,30)
        $cancel.Left = 220
    }
    $form.AcceptButton = $remove
    $form.CancelButton = $cancel
    return $form.ShowDialog() -eq [Windows.Forms.DialogResult]::OK
}

function Show-RemovalProgress {
    param([string]$DisplayName)

    $form = [Windows.Forms.Form]::new()
    $form.Text = Format-DesktopRuntimeUiCopy "windowsData.title" @{ productName=$DisplayName }
    $form.StartPosition = "CenterScreen"
    $form.ClientSize = [Drawing.Size]::new(420, 126)
    $form.FormBorderStyle = "FixedDialog"
    $form.ControlBox = $false
    $form.BackColor = [Drawing.Color]::FromArgb(28, 28, 28)
    $form.ForeColor = [Drawing.Color]::Gainsboro

    $label = [Windows.Forms.Label]::new()
    $label.Text = Format-DesktopRuntimeUiCopy "windowsData.removing"
    $label.Font = [Drawing.Font]::new("Segoe UI", 10)
    $label.Location = [Drawing.Point]::new(24, 24)
    $label.Size = [Drawing.Size]::new(370, 26)
    $form.Controls.Add($label)

    $progress = [Windows.Forms.ProgressBar]::new()
    $progress.Style = "Marquee"
    $progress.MarqueeAnimationSpeed = 28
    $progress.Location = [Drawing.Point]::new(24, 72)
    $progress.Size = [Drawing.Size]::new(370, 14)
    $form.Controls.Add($progress)
    $form.Show()
    [Windows.Forms.Application]::DoEvents()
    return $form
}

# Consent identifies this state and this registration, not just a reusable
# distribution name. Preserve the original snapshot through all rechecks.
function Get-RemovalIdentity {
    param([switch]$Unregistered)
    [void](Get-DesktopRuntimeStorageRoot $fullRoot)
    $statePath = Join-Path $fullRoot "installation.json"
    if (-not (Test-Path -LiteralPath $statePath -PathType Leaf)) {
        throw "windows_data_removal_state_missing: $(Format-DesktopRuntimeUiCopy 'windowsData.ownershipFailure')"
    }
    $state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
    if ([int]$state.schema_version -ne 1 -or $state.distro_id -ne $configuration.distroId) {
        throw "windows_data_removal_state_invalid: $(Format-DesktopRuntimeUiCopy 'windowsData.ownershipFailure')"
    }
    if ($state.installation_root_hash -ne (Get-DesktopRuntimeInstallationRootHash $fullRoot)) {
        throw "windows_data_removal_state_mismatch: $(Format-DesktopRuntimeUiCopy 'windowsData.ownershipFailure')"
    }
    $hash = (Get-FileHash -LiteralPath $statePath -Algorithm SHA256).Hash
    $rootTime = (Get-Item -LiteralPath $fullRoot -Force).CreationTimeUtc.Ticks
    $identity = "$rootTime/$hash/$($state.installation_id)"
    $registered = Get-RecoveryRegistration $configuration.distroId
    if ($Unregistered) {
        if ($registered) { throw 'windows_data_removal_readback_failed' }
        return $identity
    }
    if (!$registered -or [string]::IsNullOrWhiteSpace($registered.PSChildName) -or
        (([string]$registered.BasePath -replace '^\\\\\?\\','').TrimEnd('\') -ne (Join-Path $fullRoot 'wsl'))) {
        throw 'windows_data_removal_ownership_mismatch'
    }
    $distroStatus = Get-DesktopRuntimeDistroStatus
    if (-not $distroStatus.distro.present -or -not $distroStatus.distro.ownership_marker_present -or -not (Test-DesktopRuntimeOwnershipMarkerJson $distroStatus.distro.ownership_marker_json)) {
        throw "windows_data_removal_ownership_failed: $(Format-DesktopRuntimeUiCopy 'windowsData.ownershipFailure')"
    }
    $marker = $distroStatus.distro.ownership_marker_json | ConvertFrom-Json
    $expectedImportHash = Get-DesktopRuntimeInstallationRootHash (Join-Path $fullRoot "wsl")
    if ($marker.installation_root_hash -ne $expectedImportHash -or $marker.installation_id -ne $state.installation_id) {
        throw "windows_data_removal_ownership_mismatch: $(Format-DesktopRuntimeUiCopy 'windowsData.ownershipFailure')"
    }
    return [pscustomobject]@{ root=$identity; registration=$registered.PSChildName }
}

function Assert-RemovalIdentity {
    $observed = Get-RemovalIdentity
    if ($observed.root -ne $original.root -or $observed.registration -ne $original.registration) {
        throw 'windows_data_removal_ownership_mismatch'
    }
}

function Remove-RuntimeContents {
    param($Entries)
    # WSL owns its VHD. Consume only the previously admitted names, children
    # first. A replacement or new file prevents nonrecursive directory removal.
    $statePath = Join-Path $fullRoot 'installation.json'
    foreach ($item in $Entries) {
        if ($item.FullName -eq $statePath -or !(Test-Path -LiteralPath $item.FullName)) { continue }
        if ([IO.File]::GetAttributes($item.FullName) -band [IO.FileAttributes]::ReparsePoint) {
            throw 'windows_runtime_storage_unsafe'
        }
        if ($item -is [IO.DirectoryInfo]) { [IO.Directory]::Delete($item.FullName) }
        else { [IO.File]::Delete($item.FullName) }
    }
    [IO.File]::Delete($statePath)
    [IO.Directory]::Delete($fullRoot)
}

try {
    Import-Module -Name $modulePath -Force
    . (Join-Path $PSScriptRoot 'SetupRecovery.ps1')
    $configuration = Get-DesktopRuntimeConfiguration
    $product = Get-Content -LiteralPath $productPath -Raw | ConvertFrom-Json
    $displayName = $product.name -as [string]
    $fullRoot = [IO.Path]::GetFullPath($InstallationRoot).TrimEnd('\')
    $fullResultPath = [IO.Path]::GetFullPath($ResultPath)
    $driveRoot = [IO.Path]::GetPathRoot($fullRoot).TrimEnd('\')
    if ([string]::IsNullOrWhiteSpace($fullRoot) -or $fullRoot -eq $driveRoot -or $fullRoot.StartsWith("\\")) {
        throw "windows_data_removal_location_unsafe: $(Format-DesktopRuntimeUiCopy 'windowsData.ownershipFailure')"
    }
    if ($fullResultPath.StartsWith($fullRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw "windows_data_removal_report_location_unsafe: $(Format-DesktopRuntimeUiCopy 'windowsData.ownershipFailure')"
    }
    $reportAllowed = $true
    # An installed wrapper may never have been launched. There is then no
    # owned runtime to remove. A partially prepared root still fails closed.
    if ($InstallerReset -and -not (Test-Path -LiteralPath $fullRoot)) {
        $status = Get-DesktopRuntimeDistroStatus
        if ($status.list.exit_code -ne 0 -or $status.distro.present) { throw "windows_data_removal_state_missing" }
        $result.status = "pass"
        exit 0
    }
    $original = Get-RemovalIdentity
    if ($InstallerReset) { Stop-DesktopRuntimeForUpdate $fullRoot -Interactive }
    # Bracket the first slash so pgrep cannot match its own shell command.
    $programPattern = '[/]' + $configuration.packageRoot.Substring(1)
    $applicationProbe = Invoke-DesktopRuntimeWslCommand -Arguments @(
        "-d", $configuration.distroId, "-u", "root", "--", "sh", "-lc",
        "command -v pgrep >/dev/null 2>&1 || exit 2; if pgrep -f '[/]usr/bin/local-llm-desktop|$programPattern/src/launcher[.]mjs|$programPattern/bin/llama-server|$programPattern/src/gateway/server[.]mjs' >/dev/null; then printf running; else printf stopped; fi"
    )
    $applicationState = ((@($applicationProbe.stdout) -join "`n") -replace [char]0, "").Trim()
    if ($applicationProbe.exit_code -ne 0 -or $applicationState -notin @("running", "stopped")) {
        throw "windows_data_removal_application_probe_failed: $(Format-DesktopRuntimeUiCopy 'windowsData.ownershipFailure')"
    }
    $applicationRunning = $applicationState -eq "running"
    if ($applicationRunning) {
        throw "windows_data_removal_application_running: $(Format-DesktopRuntimeUiCopy 'windowsData.exitFirst' @{ productName=$displayName })"
    }
    if (-not (Show-RemovalConfirmation -DisplayName $displayName)) {
        $result.status = "cancelled"
        $result.detail = "Cancelled"
        # The MSI transaction has already finished. Cancelling just the
        # optional reset retains the installation, never reports a reset.
        if ($InstallerReset) { exit 0 }
        exit 2
    }
    if ($interactive) { $progressForm = Show-RemovalProgress -DisplayName $displayName }

    # Confirmation is complete; acquire the application's own incarnation slot
    # now and retain it through unregister. A later launch must not be erased.
    $operation = Enter-DesktopRuntimeOperation Remove
    Assert-RemovalIdentity
    $admission = Start-DesktopRuntimeMaintenance -ProgramRoot $configuration.packageRoot -User $configuration.runtimeUser
    if (-not $admission.ready) { throw $admission.error }
    $entries = @(Get-DesktopRuntimeStorageEntries $fullRoot -ForRemoval)
    Assert-RemovalIdentity
    $unregister = Invoke-DesktopRuntimeWslCommand -Arguments @("--unregister", $configuration.distroId)
    if ($unregister.exit_code -ne 0) { throw "windows_data_removal_unregister_failed: The owned runtime could not be removed" }
    $distroRemoved = $true
    $result.distro_removed = $true
    $listAfter = Get-DesktopRuntimeDistroStatus
    if ($listAfter.distro.present) { throw "windows_data_removal_readback_failed: The owned runtime still appears after removal" }
    Stop-DesktopRuntimeMaintenance $admission -DistributionRemoved
    $admission = $null
    if ((Get-RemovalIdentity -Unregistered) -ne $original.root) { throw 'windows_data_removal_ownership_mismatch' }
    Remove-RuntimeContents $entries
    if (Test-Path -LiteralPath $fullRoot) { throw "windows_data_removal_root_failed: The retained runtime directory could not be removed" }
    $result.runtime_root_removed = $true
    $result.status = "pass"
    $result.detail = Format-DesktopRuntimeUiCopy "windowsData.complete"
} catch {
    $result.detail = Protect-DesktopRuntimeLogText $_.Exception.Message
    if ($result.detail -match '^([a-z0-9_]+):') { $result.failure_code = $Matches[1] }
    else { $result.failure_code = "windows_data_removal_failed" }
} finally {
    # Cancel never terminates a runtime using a stale pre-dialog observation.
    if ($null -ne $admission) {
        try { Stop-DesktopRuntimeMaintenance $admission -DistributionRemoved:$distroRemoved }
        catch { $result.status='fail'; $result.detail += "; $($_.Exception.Message)"; if ([string]::IsNullOrWhiteSpace($result.failure_code)) { $result.failure_code='windows_maintenance_stop_failed' } }
    }
    if ($operation) { Exit-DesktopRuntimeOperation $operation }
    if ($null -ne $progressForm) {
        $progressForm.Close()
        $progressForm.Dispose()
    }
    Write-RemovalResult
}

if ($interactive) {
    Add-Type -AssemblyName System.Windows.Forms
    $message = if ($result.status -eq "pass") { Format-DesktopRuntimeUiCopy "windowsData.complete" }
    elseif ($result.failure_code -eq "windows_data_removal_application_running") { Format-DesktopRuntimeUiCopy "windowsData.exitFirst" @{ productName=$displayName } }
    else { Format-DesktopRuntimeUiCopy "windowsData.failure" }
    $icon = if ($result.status -eq "pass") { [Windows.Forms.MessageBoxIcon]::Information } else { [Windows.Forms.MessageBoxIcon]::Error }
    [void][Windows.Forms.MessageBox]::Show($message, (Format-DesktopRuntimeUiCopy "windowsData.title" @{ productName=$displayName }), [Windows.Forms.MessageBoxButtons]::OK, $icon)
}
if ($result.status -eq "pass") { exit 0 }
if ($result.status -eq "cancelled") { exit 2 }
exit 1
