param([string]$InstalledRoot = "", [switch]$AllowCandidate, [string]$InstallationRoot = "")

$ErrorActionPreference = "Stop"
Set-StrictMode -Version 3.0
if ([string]::IsNullOrWhiteSpace($InstalledRoot)) {
    $InstalledRoot = $PSScriptRoot
}
if ([string]::IsNullOrWhiteSpace($InstallationRoot)) { $InstallationRoot = Join-Path $InstalledRoot "runtime" }

$required = @(
    "HACCU.exe", "mira-browser-supervisor.exe", "windows-browser.json", "MinGW-runtime-copyright",
    "MinGW-w64-runtime.txt", "WiX-LICENSE.txt", "WiX-SOURCE.txt", "wix3-3.14.1-wrapper-source.tar.gz",
    "DesktopWslRuntime.psm1", "offline-apt.sh", "DesktopRuntimePackage.ps1", "DesktopRuntimeDependencies.ps1", "ubuntu-dependencies.sh", "DesktopRuntimeStorage.ps1", "DesktopRuntimeMaintenance.ps1", "DesktopRuntimeReports.ps1",
    "Enable-DesktopRuntimePrerequisites.ps1",
    "Install-DesktopRuntime.ps1",
    "Launch-DesktopRuntime.ps1", "windows-window-owner.ps1",
    "Remove-DesktopRuntimeData.ps1",
    "Repair-DesktopRuntime.ps1",
    "Prepare-DesktopRuntime.ps1",
    "SetupRecovery.ps1",
    "Setup-DesktopRuntime.ps1",
    "verify-install.ps1",
    "runtime-config.json",
    "product.json",
    "ui-text.json",
    "linux-package.json"
)
foreach ($name in $required) { if (-not (Test-Path -LiteralPath (Join-Path $InstalledRoot $name) -PathType Leaf)) { throw "Installed Windows wrapper is missing $name" } }
$packages = @(Get-ChildItem -LiteralPath (Join-Path $InstalledRoot "payload\linux") -Filter "*.deb" -File)
if ($packages.Count -ne 1) { throw "Installed Windows wrapper must contain exactly one Linux package" }
$linuxPackageManifest = Get-Content -LiteralPath (Join-Path $InstalledRoot "linux-package.json") -Raw | ConvertFrom-Json
$linuxPackageSha256 = (Get-FileHash -LiteralPath $packages[0].FullName -Algorithm SHA256).Hash.ToLowerInvariant()
if ([int]$linuxPackageManifest.schemaVersion -ne 1 `
    -or $linuxPackageManifest.file -ne $packages[0].Name `
    -or [int64]$linuxPackageManifest.bytes -ne $packages[0].Length `
    -or $linuxPackageManifest.sha256 -ne $linuxPackageSha256) {
    throw "Installed Linux package does not match its verified manifest"
}
$tokens = $null
$parseErrors = $null
foreach ($script in @("DesktopRuntimePackage.ps1", "DesktopRuntimeDependencies.ps1", "DesktopRuntimeStorage.ps1", "DesktopRuntimeMaintenance.ps1", "DesktopRuntimeReports.ps1", "Enable-DesktopRuntimePrerequisites.ps1", "Install-DesktopRuntime.ps1", "Launch-DesktopRuntime.ps1", "windows-window-owner.ps1", "Remove-DesktopRuntimeData.ps1", "Prepare-DesktopRuntime.ps1", "Repair-DesktopRuntime.ps1", "SetupRecovery.ps1", "Setup-DesktopRuntime.ps1", "verify-install.ps1")) {
    [void][Management.Automation.Language.Parser]::ParseFile((Join-Path $InstalledRoot $script), [ref]$tokens, [ref]$parseErrors)
    if (@($parseErrors).Count -ne 0) { throw "Installed PowerShell script does not parse: $script" }
}
function Assert-SetupComplete {
    foreach ($pending in @("repair.pending", "setup-attempt.json")) {
        if (Test-Path -LiteralPath (Join-Path $InstallationRoot $pending)) {
            throw "Windows runtime setup or repair is pending: $pending"
        }
    }
    [void](Get-DesktopRuntimeStorageRoot $InstallationRoot)
}
Import-Module (Join-Path $InstalledRoot "DesktopWslRuntime.psm1") -Force
$configuration = Get-DesktopRuntimeConfiguration -Path (Join-Path $InstalledRoot "runtime-config.json")
Assert-SetupComplete
$nativeWindowsFiles = @(Get-ChildItem -LiteralPath $InstalledRoot -Recurse -File | Where-Object { $_.Extension -match '^\.(exe|dll)$' })
$browserConfig = Get-Content -LiteralPath (Join-Path $InstalledRoot 'windows-browser.json') -Raw | ConvertFrom-Json
$browserHelper = Join-Path $InstalledRoot 'mira-browser-supervisor.exe'
if ($browserConfig.filename -ne 'mira-browser-supervisor.exe' -or $nativeWindowsFiles.Count -ne 2 -or
    $browserHelper -notin $nativeWindowsFiles.FullName -or
    (Join-Path $InstalledRoot 'HACCU.exe') -notin $nativeWindowsFiles.FullName -or
    (Get-FileHash -LiteralPath (Join-Path $InstalledRoot 'HACCU.exe')).Hash -ne $browserConfig.launcher.sha256 -or
    (Get-FileHash -LiteralPath $browserHelper -Algorithm SHA256).Hash.ToLowerInvariant() -ne $browserConfig.sha256) {
    throw 'Unexpected native Windows binary: expected only the pinned launcher and browser Job supervisor'
}

$preflight = Invoke-DesktopRuntimePreflight -InstallationRoot $InstallationRoot -RequiredFreeBytes 0
$installationStatePath = Join-Path $InstallationRoot "installation.json"
$installationState = if (Test-Path -LiteralPath $installationStatePath -PathType Leaf) { Get-Content -LiteralPath $installationStatePath -Raw | ConvertFrom-Json } else { $null }
$linuxPackageCurrent = if ($null -eq $installationState) { $null } else { ($installationState.package_sha256 -as [string]) -eq $linuxPackageSha256 }

$product = Get-Content -LiteralPath (Join-Path $InstalledRoot "product.json") -Raw | ConvertFrom-Json
$copy = Get-Content -LiteralPath (Join-Path $InstalledRoot "ui-text.json") -Encoding UTF8 -Raw | ConvertFrom-Json
$displayName = "$($product.name) $($product.displayVersion)"
$removeDataShortcutName = ([string]$copy.windowsData.shortcut).Replace("{productName}", [string]$product.name)
$startMenuShortcut = Test-Path -LiteralPath (Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\$displayName\$displayName.lnk")
$desktopShortcut = Test-Path -LiteralPath (Join-Path ([Environment]::GetFolderPath("Desktop")) "$displayName.lnk")
$dataRemovalShortcut = Test-Path -LiteralPath (Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\$displayName\$removeDataShortcutName.lnk")

$desktopRequested = (Get-ItemPropertyValue -LiteralPath "HKCU:\Software\LocalAIDesktopRuntime" -Name DesktopShortcutInstalled -ErrorAction SilentlyContinue) -eq 1
if (-not $startMenuShortcut -or ($desktopRequested -and -not $desktopShortcut) -or -not $dataRemovalShortcut) { throw "One or more Windows shortcuts are missing" }
if ($null -ne $installationState -and -not $linuxPackageCurrent) { throw "The retained Linux application has not been updated to the packaged release" }

if ($null -eq $installationState -or -not $linuxPackageCurrent -or $preflight.classification.distro_status -ne "owned" -or $preflight.classification.status -ne "pass") { throw "The exact owned WSL application is not installed and ready for verification" }
if ([int]$installationState.schema_version -ne 1 -or $installationState.distro_id -ne $configuration.distroId -or
    $installationState.installation_id -isnot [string] -or [string]::IsNullOrWhiteSpace($installationState.installation_id) -or
    $installationState.installation_root_hash -ne (Get-DesktopRuntimeInstallationRootHash $InstallationRoot)) {
    throw "The retained installation state does not belong to the selected runtime root"
}
if (-not (Test-DesktopRuntimeOwnershipMarkerJson $preflight.distro.ownership_marker_json)) { throw "The owned runtime marker is invalid" }
$marker = $preflight.distro.ownership_marker_json | ConvertFrom-Json
$expectedImportHash = Get-DesktopRuntimeInstallationRootHash (Join-Path $InstallationRoot "wsl")
if ($marker.installation_root_hash -ne $expectedImportHash -or $marker.installation_id -ne $installationState.installation_id) {
    throw "The owned WSL runtime does not belong to the selected installation"
}
if (!$linuxPackageManifest.PSObject.Properties['inventorySha256'] -or $linuxPackageManifest.inventorySha256 -isnot [string] -or
    $linuxPackageManifest.inventorySha256 -notmatch '^[0-9a-f]{64}$' -or
    !$linuxPackageManifest.PSObject.Properties['candidate'] -or $linuxPackageManifest.candidate -isnot [bool] `
    -or ($linuxPackageManifest.candidate -and -not $AllowCandidate)) {
    throw "The installed Linux package receipt has no usable inventory digest or release identity"
}
function Get-InstalledInventorySha256 {
    $hashed = Invoke-DesktopRuntimeWslCommand -Arguments @("-d", $configuration.distroId, "-u", $configuration.runtimeUser, "--", "sha256sum", "--", "$($configuration.packageRoot)/release-files.json")
    $line = if ($hashed.exit_code -eq 0) { @($hashed.stdout)[0] -as [string] } else { $null }
    if ($line -notmatch '^([0-9a-f]{64})[ \t]') { throw "The installed Linux application inventory could not be read" }
    return $Matches[1]
}
function Assert-InstalledInventoryCurrent {
    if ((Get-InstalledInventorySha256) -ne $linuxPackageManifest.inventorySha256) { throw "The installed Linux application inventory does not match the packaged release" }
}
Assert-InstalledInventoryCurrent
$verifyArguments = @("-d", $configuration.distroId, "-u", $configuration.runtimeUser, "--", "$($configuration.packageRoot)/node/bin/node", "$($configuration.packageRoot)/scripts/verify-installed-tree.mjs", "--root", $configuration.packageRoot)
if ($AllowCandidate) { $verifyArguments += "--allow-candidate" }
$installed = Invoke-DesktopRuntimeWslCommand -Arguments $verifyArguments
if ($installed.exit_code -ne 0) { throw "The actual installed Linux payload failed verification" }
Assert-InstalledInventoryCurrent
Assert-SetupComplete
[pscustomobject]@{
    status = "pass"
    installed_root = $InstalledRoot
    installation_root = $InstallationRoot
    linux_package = $packages[0].Name
    linux_package_sha256 = $linuxPackageSha256
    linux_package_current = $linuxPackageCurrent
    installed_payload_verified = $true
    native_windows_files = $nativeWindowsFiles.Count
    distro_id = $configuration.distroId
    preflight = $preflight.classification
    start_menu_shortcut = $startMenuShortcut
    desktop_shortcut = $desktopShortcut
    data_removal_shortcut = $dataRemovalShortcut
} | ConvertTo-Json -Depth 8
