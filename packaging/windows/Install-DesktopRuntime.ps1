param(
    [string]$ModulePath = "",
    [string]$InstallationRoot = "",
    [string]$PackagePath = "",
    [string]$PackageRelease = "",
    [string]$ResultPath = "",
    [string]$ProgressPath = "",
    [string]$OfflineRoot = "",
    [string]$WorkerId = ""
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version 3.0
$utf8NoBom = [Text.UTF8Encoding]::new($false)
$scriptRoot = $PSScriptRoot

. (Join-Path $PSScriptRoot 'DesktopRuntimeReports.ps1')

function Resolve-SinglePackage {
    param([Parameter(Mandatory = $true)][string]$Directory)
    $matches = @(Get-ChildItem -LiteralPath $Directory -Filter "*.deb" -File -ErrorAction SilentlyContinue)
    if ($matches.Count -ne 1) { throw "windows_wsl_package_missing_linux_deb: expected exactly one Linux package" }
    return $matches[0].FullName
}

if ([string]::IsNullOrWhiteSpace($ModulePath)) { $ModulePath = Join-Path $scriptRoot "DesktopWslRuntime.psm1" }
if ([string]::IsNullOrWhiteSpace($InstallationRoot)) { $InstallationRoot = Join-Path $PSScriptRoot "runtime" }
if ([string]::IsNullOrWhiteSpace($ResultPath)) { $ResultPath = Join-Path $InstallationRoot "logs\windows-wsl-install-report.json" }

$result = [ordered]@{
    schema_version = 1
    worker_id = $WorkerId
    status = "fail"
    failure_code = $null
    detail = $null
    installation_root = [IO.Path]::GetFullPath($InstallationRoot)
    preflight = [ordered]@{ status="not_run"; detail=$null }
    rootfs = [ordered]@{ status="not_run"; detail=$null; downloaded=$false }
    import = [ordered]@{ status="not_run"; detail=$null; created=$false }
    package = [ordered]@{ status="not_run"; detail=$null; sha256=$null }
    data = [ordered]@{ status="preserved"; detail="Application data is retained during install, update and repair" }
}

function Invoke-GuardedInstall {
try {
    Write-DesktopCheckpoint $result $ResultPath 'preflight'
    $configuration = Get-DesktopRuntimeConfiguration
    $OfflineRoot = Resolve-DesktopRuntimeOfflineRoot -Configuration $configuration -OfflineRoot $OfflineRoot
    $preflight = Invoke-DesktopRuntimePreflight -InstallationRoot $InstallationRoot -SetupProbe:([bool]$ProgressPath) -ProgressPath $ProgressPath
    $result.preflight.status = $preflight.classification.status
    $result.preflight.detail = $preflight.classification.detail
    if ($preflight.classification.status -ne "pass") { throw "$($preflight.classification.failure_code): $($preflight.classification.detail)" }

    New-Item -ItemType Directory -Path $InstallationRoot -Force | Out-Null
    $statePath = Join-Path $InstallationRoot "installation.json"
    $installationId = $null
    if (Test-Path -LiteralPath $statePath -PathType Leaf) {
        $savedState = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
        $installationId = $savedState.installation_id -as [string]
        if ($preflight.classification.distro_status -eq 'owned' -and
            ($preflight.distro.ownership_marker_json | ConvertFrom-Json).installation_id -ne $installationId) {
            throw 'wsl_distro_installation_mismatch'
        }
    }
    if ([string]::IsNullOrWhiteSpace($installationId)) { $installationId = [Guid]::NewGuid().ToString("D") }

    Write-DesktopCheckpoint $result $ResultPath 'package_verification'
    if ([string]::IsNullOrWhiteSpace($PackagePath)) {
        $PackagePath = Resolve-SinglePackage -Directory (Join-Path $scriptRoot "payload\linux")
    }
    if ([string]::IsNullOrWhiteSpace($PackageRelease)) { $PackageRelease = [IO.Path]::GetFileNameWithoutExtension($PackagePath) }
    $packageManifestPath = Join-Path $scriptRoot "linux-package.json"
    if (-not (Test-Path -LiteralPath $packageManifestPath -PathType Leaf)) {
        throw "windows_wsl_package_manifest_missing: The Linux package manifest is unavailable"
    }
    $packageManifest = Get-Content -LiteralPath $packageManifestPath -Raw | ConvertFrom-Json
    $packageItem = Get-Item -LiteralPath $PackagePath -ErrorAction Stop
    if ($ProgressPath) { [IO.File]::WriteAllText($ProgressPath, "verifyingPackage") }
    $packageSha256 = (Get-FileHash -LiteralPath $PackagePath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ([int]$packageManifest.schemaVersion -ne 1 `
        -or $packageManifest.file -ne $packageItem.Name `
        -or [int64]$packageManifest.bytes -ne $packageItem.Length `
        -or $packageManifest.sha256 -ne $packageSha256) {
        throw "windows_wsl_package_manifest_mismatch: The Linux package does not match its verified manifest"
    }
    $result.package.sha256 = $packageSha256
    $result.package['file'] = $packageItem.Name
    if ($packageManifest.PSObject.Properties["version"]) { $result.package["version"] = $packageManifest.version }

    Write-DesktopCheckpoint $result $ResultPath 'ubuntu_import'
    if ($ProgressPath) { [IO.File]::WriteAllText($ProgressPath, "preparingUbuntu") }
    $attemptFile = Join-Path $InstallationRoot 'setup-attempt.json'
    $attempt = $null
    if (Test-Path -LiteralPath $attemptFile) {
        . (Join-Path $PSScriptRoot 'SetupRecovery.ps1')
        $savedAttempt = Get-Content -LiteralPath $attemptFile -Raw | ConvertFrom-Json
        if (!$savedAttempt.PSObject.Properties['resumeOnly'] -and $savedAttempt.product -eq (Get-RecoveryProduct)) { $attempt = $savedAttempt }
    }
    $source = if ($OfflineRoot) {
        @{ RootfsPath = Join-Path $OfflineRoot $configuration.rootfs.file }
    } else { @{ CacheDirectory = Join-Path $InstallationRoot "cache" } }
    if ($attempt) {
        $installationId = $attempt.id
        $recoveryHelpers = Join-Path $PSScriptRoot "SetupRecovery.ps1"
        $source.OnImported = {
            . $recoveryHelpers
            $registered = Get-RecoveryRegistration $configuration.distroId
            if (-not $registered) { throw 'Cannot verify registration of the newly imported distribution.' }
            $ownership = @{ attempt=$attempt.id; registration=$registered.PSChildName }
            [IO.File]::WriteAllText((Join-Path $InstallationRoot 'setup-import.json'),($ownership | ConvertTo-Json))
        }.GetNewClosure()
    }
    if ($ProgressPath) { $source.ProgressPath = $ProgressPath }
    $import = Import-DesktopRuntimeDistribution @source `
        -ImportDirectory (Join-Path $InstallationRoot "wsl") `
        -PackageRelease $PackageRelease `
        -InstallationId $installationId
    if ($import.status -eq "pass") {
        $result.rootfs.status = if ($import.created) { "pass" } else { "not_needed" }
        $result.rootfs.detail = $import.detail
        if ($import.created) { $result.rootfs.downloaded = $import.downloaded }
    }
    $result.import.status = $import.status
    $result.import.detail = $import.detail
    $result.import.created = if ($null -ne $import.PSObject.Properties["created"]) { [bool]$import.created } else { $false }
    if ($import.status -ne "pass") { throw "$($import.failure_code): $($import.detail)" }

    if ($ProgressPath) { [IO.File]::WriteAllText($ProgressPath, "installingApp") }
    if (!$result.import.created -and (Test-Path -LiteralPath $statePath -PathType Leaf)) {
        Write-DesktopCheckpoint $result $ResultPath 'stop_existing_runtime'
        Stop-DesktopRuntimeForUpdate $InstallationRoot
    }
    Write-DesktopCheckpoint $result $ResultPath 'stage_package'
    $publish = ${function:Write-DesktopCheckpoint}
    $document = $result
    $reportPath = $ResultPath
    $checkpoint = { param($Step) & $publish $document $reportPath $Step }.GetNewClosure()
    $install = Install-DesktopRuntimePackage -Checkpoint $checkpoint -ProgressPath $ProgressPath `
        -PackagePath $PackagePath -OfflineRoot $OfflineRoot `
        -ExpectedSha256 $packageSha256 `
        -StatePath $statePath `
        -InstallLogPath (Join-Path $InstallationRoot "logs\windows-wsl-install-output.txt")
    $result.package.status = $install.status
    $result.package.detail = $install.detail
    if ($install.status -ne "pass") { throw "$($install.failure_code): $($install.detail)" }

    if ($ProgressPath) { [IO.File]::WriteAllText($ProgressPath, "finishing") }
    Write-DesktopCheckpoint $result $ResultPath 'write_installation'
    $state = [ordered]@{
        schema_version = 1
        installation_id = $import.installation_id
        installation_root_hash = Get-DesktopRuntimeInstallationRootHash $InstallationRoot
        distro_id = $configuration.distroId
        package_release = $PackageRelease
        package_sha256 = $packageSha256
        installed_at_utc = [DateTime]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ")
    }
    [IO.File]::WriteAllText($statePath, (($state | ConvertTo-Json) + "`n"), $utf8NoBom)
    Protect-DesktopRuntimeStorage -InstallationRoot $InstallationRoot
    $repairPending = Join-Path $InstallationRoot "repair.pending"
    if (Test-Path -LiteralPath $repairPending) { Remove-Item -LiteralPath $repairPending -Force }
    $result.status = "pass"
    $result.detail = "The private WSL2 application runtime is ready"
} catch {
    $result.detail = $_.Exception.Message
    if ($null -ne (Get-Command Protect-DesktopRuntimeLogText -ErrorAction SilentlyContinue)) {
        $result.detail = Protect-DesktopRuntimeLogText $result.detail
    }
    if ($result.detail -match '^([a-z0-9_]+):') { $result.failure_code = $Matches[1] }
    else { $result.failure_code = "windows_wsl_install_failed" }
    if ($result.failure_code -match '^(wsl_missing|wsl_update_required|wsl_reboot_required|wsl2_virtualization_unavailable)$') {
        $result.status = "blocked"
    }
}

Write-DesktopCheckpoint $result $ResultPath 'install_result' -Final
if ($result.status -eq "pass") { exit 0 }
if ($result.status -eq "blocked") { exit 2 }
exit 1
}

# A refused root must not even receive a failure log.
Import-Module -Name $ModulePath -Force
$operation = Enter-DesktopRuntimeOperation Install
try {
    $InstallationRoot = Get-DesktopRuntimeStorageRoot $InstallationRoot
    Initialize-DesktopReports $InstallationRoot
    Invoke-GuardedInstall
} finally {
    Exit-DesktopRuntimeOperation $operation
}
