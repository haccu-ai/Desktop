param(
    [string]$InputDir = $PSScriptRoot,
    [string]$BuildRoot = (Join-Path $env:USERPROFILE "local-llm-wsl-wrapper-build"),
    [string]$OfflineDir = ""
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version 3.0
$Stage = Join-Path $BuildRoot "payload"
$Obj = Join-Path $BuildRoot "obj"
$WixBin = "C:\Program Files (x86)\WiX Toolset v3.14\bin"

$manifestPath = Join-Path $InputDir "payload-manifest.json"
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
if ($manifest.version -ne 1 -or @($manifest.inputs).Count -eq 0) { throw "Invalid Windows WSL payload manifest" }
$required = @(
    "mira-browser-supervisor.exe", "windows-browser.json", "MinGW-runtime-copyright",
    "MinGW-w64-runtime.txt", "WiX-LICENSE.txt", "WiX-SOURCE.txt", "wix3-3.14.1-wrapper-source.tar.gz",
    "DesktopWslRuntime.psm1", "offline-apt.sh", "DesktopRuntimePackage.ps1", "DesktopRuntimeDependencies.ps1", "ubuntu-dependencies.sh", "DesktopRuntimeStorage.ps1", "DesktopRuntimeMaintenance.ps1", "DesktopRuntimeReports.ps1",
    "Enable-DesktopRuntimePrerequisites.ps1",
    "Install-DesktopRuntime.ps1",
    "Launch-DesktopRuntime.ps1", "windows-window-owner.ps1",
    "Remove-DesktopRuntimeData.ps1",
    "Repair-DesktopRuntime.ps1",
    "SetupRecovery.ps1", "DesktopSetupWindow.ps1", "Prepare-DesktopRuntime.ps1",
    "Setup-DesktopRuntime.ps1",
    "verify-install.ps1",
    "verify-wsl-module.ps1",
    "runtime-config.json",
    "product.json",
    "ui-text.json",
    "linux-package.json",
    "HACCU.exe", "InstallFolder.dll", "Mira.ico", "MiraWizardBanner.bmp", "MiraWizardDialog.bmp",
    "Product.wxs",
    "windows-License.rtf"
)
$declared = @($manifest.inputs | ForEach-Object { [string]$_.file })
foreach ($name in $required) { if ($name -notin $declared) { throw "Windows WSL payload manifest is missing $name" } }
if (($declared -contains "OfflineFiles.wxs") -ne [bool]$OfflineDir) { throw "Offline build inputs and -OfflineDir must be used together" }
$packages = @($declared | Where-Object { $_.ToLowerInvariant().EndsWith(".deb") })
if ($packages.Count -ne 1) { throw "Windows WSL payload manifest must contain exactly one Linux .deb" }

# Verify every transferred byte before deleting or replacing a prior build.
foreach ($input in @($manifest.inputs)) {
    $name = [string]$input.file
    if ([IO.Path]::GetFileName($name) -ne $name -or $declared.Where({ $_ -eq $name }).Count -ne 1) { throw "Unsafe or duplicate Windows WSL payload filename" }
    $file = Join-Path $InputDir $name
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Windows WSL payload is missing: $name" }
    $item = Get-Item -LiteralPath $file
    if ($item.Length -ne [int64]$input.bytes) { throw "Windows WSL payload size mismatch: $name" }
    $hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($hash -ne [string]$input.sha256) { throw "Windows WSL payload SHA-256 mismatch: $name" }
}

$receipt = Get-Content -LiteralPath (Join-Path $InputDir "linux-package.json") -Encoding UTF8 -Raw | ConvertFrom-Json
$deb = $manifest.inputs | Where-Object { $_.file -eq $packages[0] }
if ($receipt.schemaVersion -ne 1 -or $receipt.file -ne $deb.file -or $receipt.bytes -ne $deb.bytes -or
    $receipt.sha256 -ne $deb.sha256 -or $receipt.candidate -ne $false -or $receipt.source -notmatch '^[a-f0-9]{40}$') {
    throw "Linux package build receipt mismatch"
}
& (Join-Path $InputDir "verify-wsl-module.ps1")

# Never erase a caller-selected directory. Repeated builds use a fresh empty
# output location; verified source inputs and previous evidence stay intact.
$inputFull = [IO.Path]::GetFullPath($InputDir).TrimEnd('\')
$buildFull = [IO.Path]::GetFullPath($BuildRoot).TrimEnd('\')
if ($buildFull -eq [IO.Path]::GetPathRoot($buildFull).TrimEnd('\') `
    -or $buildFull.Equals($inputFull, [StringComparison]::OrdinalIgnoreCase) `
    -or $inputFull.StartsWith($buildFull + '\', [StringComparison]::OrdinalIgnoreCase) `
    -or $buildFull.StartsWith($inputFull + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw "windows_build_root_unsafe: choose an output directory separate from the inputs"
}
if (Test-Path -LiteralPath $BuildRoot) {
    $buildItem = Get-Item -LiteralPath $BuildRoot -Force
    if (-not $buildItem.PSIsContainer -or ($buildItem.Attributes -band [IO.FileAttributes]::ReparsePoint) `
        -or @(Get-ChildItem -LiteralPath $BuildRoot -Force).Count -ne 0) {
        throw "windows_build_root_not_empty: choose a fresh empty output directory"
    }
}
New-Item -ItemType Directory -Force -Path $Stage, $Obj, (Join-Path $Stage "payload\linux") | Out-Null

foreach ($name in @("DesktopWslRuntime.psm1", "offline-apt.sh", "DesktopRuntimePackage.ps1", "DesktopRuntimeDependencies.ps1", "ubuntu-dependencies.sh", "DesktopRuntimeStorage.ps1", "DesktopRuntimeMaintenance.ps1", "DesktopRuntimeReports.ps1", "Enable-DesktopRuntimePrerequisites.ps1", "Install-DesktopRuntime.ps1", "Launch-DesktopRuntime.ps1", "windows-window-owner.ps1", "Remove-DesktopRuntimeData.ps1", "SetupRecovery.ps1", "DesktopSetupWindow.ps1", "Prepare-DesktopRuntime.ps1", "Repair-DesktopRuntime.ps1", "Setup-DesktopRuntime.ps1", "verify-install.ps1", "runtime-config.json", "product.json", "ui-text.json", "linux-package.json", "mira-browser-supervisor.exe", "windows-browser.json", "MinGW-runtime-copyright", "MinGW-w64-runtime.txt", "WiX-LICENSE.txt", "WiX-SOURCE.txt", "wix3-3.14.1-wrapper-source.tar.gz")) {
    Copy-Item -LiteralPath (Join-Path $InputDir $name) -Destination (Join-Path $Stage $name)
}
$stagedDeb = Join-Path (Join-Path $Stage "payload\linux") $packages[0]
Copy-Item -LiteralPath (Join-Path $InputDir $packages[0]) -Destination $stagedDeb
if ((Get-FileHash -LiteralPath $stagedDeb -Algorithm SHA256).Hash -ne $receipt.sha256) {
    throw "Staged Linux package changed after transfer verification"
}

$product = Get-Content -LiteralPath (Join-Path $InputDir "product.json") -Encoding UTF8 -Raw | ConvertFrom-Json
$copy = Get-Content -LiteralPath (Join-Path $InputDir "ui-text.json") -Encoding UTF8 -Raw | ConvertFrom-Json
$metadata = Get-Content -LiteralPath (Join-Path $InputDir "build-metadata.json") -Encoding UTF8 -Raw | ConvertFrom-Json
if ($metadata.packageVersion -ne $receipt.version -or $metadata.linuxArtifact -ne $receipt.file) {
    throw "Windows build metadata does not match the Linux package receipt"
}
if ($metadata.name -ne $product.name -or $metadata.displayVersion -ne $product.displayVersion -or $metadata.version -ne $product.version -or $metadata.releaseLabel -ne $product.releaseLabel) {
    throw "Windows build metadata does not match product.json"
}
$output = Join-Path $BuildRoot ([string]$metadata.windowsArtifact)
$packageDescription = [string]$copy.windowsSetup.packageDescription
$removeDataShortcutName = ([string]$copy.windowsData.shortcut).Replace("{productName}", [string]$product.name)
if ([string]::IsNullOrWhiteSpace($packageDescription) -or [string]::IsNullOrWhiteSpace($removeDataShortcutName)) {
    throw "Canonical Windows package copy is incomplete"
}

$wixInputs = @((Join-Path $InputDir "Product.wxs"))
$wixObjects = @((Join-Path $Obj "Product.wixobj"))
$offlineDefines = @()
if ($OfflineDir) {
    $OfflineDir = (Resolve-Path -LiteralPath $OfflineDir).Path
    if ((Get-Content -LiteralPath (Join-Path $OfflineDir "mira-deb.sha256") -Raw).Trim() -ne $receipt.sha256) {
        throw "Offline repository Linux package mismatch"
    }
    $fragment = Join-Path $InputDir "OfflineFiles.wxs"
    if (-not (Test-Path -LiteralPath $fragment -PathType Leaf)) { throw "Missing offline WiX inventory" }
    $inventory = Join-Path $InputDir "offline-inventory.txt"
    if ("offline-inventory.txt" -notin $declared -or
        (Get-FileHash -LiteralPath $inventory).Hash -ne (Get-FileHash -LiteralPath (Join-Path $OfflineDir "SHA256SUMS")).Hash) {
        throw "Offline inventory mismatch"
    }
    foreach ($line in Get-Content -LiteralPath $inventory) {
        if ($line -notmatch '^([0-9a-f]{64})  \./([a-zA-Z0-9_.+~/\-]+)$') { throw "Invalid offline inventory" }
        $expected = $Matches[1]
        $relative = $Matches[2]
        if ($relative.Split('/') -contains '..') { throw "Invalid offline path" }
        if ((Get-FileHash -LiteralPath (Join-Path $OfflineDir $relative)).Hash -ne $expected) { throw "Offline file mismatch: $relative" }
    }
    $wixInputs += $fragment
    $wixObjects += Join-Path $Obj "OfflineFiles.wixobj"
    $offlineDefines += "-dOfflineDir=$OfflineDir"
    $output = [IO.Path]::ChangeExtension($output, $null).TrimEnd('.') + "-offline.msi"
}

$configPath = Join-Path $Stage "runtime-config.json"
$config = Get-Content -Raw -LiteralPath $configPath | ConvertFrom-Json
if ($OfflineDir) { $config | Add-Member -NotePropertyName embeddedOfflinePayload -NotePropertyValue $true }
if ([string]::IsNullOrWhiteSpace($metadata.installationChoices.warning)) { throw 'windows_ui_copy_missing_key' }
$config | Add-Member -NotePropertyName installerResetWarning -NotePropertyValue $metadata.installationChoices.warning
$config | ConvertTo-Json -Depth 10 | Set-Content -Encoding UTF8 -LiteralPath $configPath

# These extensions contribute code and UI directly to the MSI. Match the included sources.
$wixUtil = Join-Path $WixBin "WixUtilExtension.dll"
$wixUI = Join-Path $WixBin "WixUIExtension.dll"
if ((Get-FileHash -LiteralPath $wixUtil -Algorithm SHA256).Hash -ne "bf55a3072b449d0e99a9f9af48bba7f07689833935024c90b2f8a13e167c9e0a" -or
    (Get-FileHash -LiteralPath $wixUI -Algorithm SHA256).Hash -ne "c6b8227782a7268b54c0c161ca300fae869a53ce9889d19c16b6b900ac468dc3") {
    throw "WiX extensions do not match the included 3.14.1 source"
}

& (Join-Path $WixBin "candle.exe") -nologo -arch x64 `
  "-dSourceDir=$Stage" "-dPackagingDir=$InputDir" "-dManufacturer=$($metadata.copyrightHolder)" `
  "-dProductName=$($metadata.installDirectoryName)" "-dProductDisplayName=$($metadata.displayName)" "-dProductVersion=$($metadata.msiVersion)" `
  "-dChoiceRepair=$($metadata.installationChoices.repair)" "-dChoiceUpdate=$($metadata.installationChoices.update)" `
  "-dChooseFolder=$($metadata.installationChoices.chooseFolder)" `
  "-dProfileBackup=$($metadata.installationChoices.profileBackup)" `
  "-dChoiceTitle=$($metadata.installationChoices.title)" "-dChoiceFresh=$($metadata.installationChoices.fresh)" `
  "-dLinuxPackageName=$($packages[0])" `
  "-dPackageDescription=$packageDescription" "-dRemoveDataShortcutName=$removeDataShortcutName" `
  -ext $wixUtil -ext $wixUI `
  -out "$Obj\" @offlineDefines @wixInputs
if ($LASTEXITCODE -ne 0) { throw "WiX compilation failed with exit code $LASTEXITCODE" }

& (Join-Path $WixBin "light.exe") -nologo -spdb -cultures:en-us `
  -ext $wixUtil -ext $wixUI `
  -out $output @wixObjects
if ($LASTEXITCODE -ne 0) { throw "WiX link failed with exit code $LASTEXITCODE" }

Get-Item $output | Select-Object FullName, Length, LastWriteTime | Format-List
