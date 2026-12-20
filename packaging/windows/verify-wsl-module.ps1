param(
    [string]$ModulePath = (Join-Path $PSScriptRoot "DesktopWslRuntime.psm1")
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version 3.0

function Assert-Contract {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw "windows_wsl_contract_failed: $Message" }
}

Import-Module -Name $ModulePath -Force

foreach ($scriptName in @("DesktopRuntimePackage.ps1", "DesktopRuntimeStorage.ps1", "DesktopRuntimeMaintenance.ps1", "Enable-DesktopRuntimePrerequisites.ps1", "Install-DesktopRuntime.ps1", "Prepare-DesktopRuntime.ps1", "Repair-DesktopRuntime.ps1", "Launch-DesktopRuntime.ps1", "Remove-DesktopRuntimeData.ps1", "SetupRecovery.ps1", "Setup-DesktopRuntime.ps1", "build.ps1", "verify-install.ps1")) {
    $scriptPath = Join-Path $PSScriptRoot $scriptName
    Assert-Contract (Test-Path -LiteralPath $scriptPath -PathType Leaf) "$scriptName is present"
    $tokens = $null
    $parseErrors = $null
    [void][Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$tokens, [ref]$parseErrors)
    Assert-Contract (@($parseErrors).Count -eq 0) "$scriptName parses under Windows PowerShell"
}

$configuration = Get-DesktopRuntimeConfiguration
$copy = Get-DesktopRuntimeUiCopy
Assert-Contract ($configuration.schemaVersion -eq 1) "configuration schema"
Assert-Contract ($configuration.rootfs.url -match '^https://releases\.ubuntu\.com/') "Canonical rootfs origin"
Assert-Contract ($configuration.rootfs.sha256 -match '^[a-f0-9]{64}$') "rootfs SHA-256 pin"
Assert-Contract ((Format-DesktopRuntimeUiCopy "windowsSetup.preparing" @{ productName="Example" }) -eq "Preparing Example") "canonical Windows setup copy"
Assert-Contract ((Format-DesktopRuntimeUiCopy "windowsData.remove") -eq "Remove Data") "canonical retained-data copy"

$payload = ConvertTo-DesktopRuntimeShellPayloadBase64 -ScriptText "first`r`nsecond`rthird"
$decoded = [Text.UTF8Encoding]::new($false).GetString([Convert]::FromBase64String($payload))
Assert-Contract ($decoded -eq "first`nsecond`nthird") "LF-only UTF-8 command transport"
Assert-Contract ((ConvertTo-DesktopRuntimeLinuxPath "C:\fixture\package.deb") -eq "/mnt/c/fixture/package.deb") "Windows-to-WSL path conversion"
Assert-Contract ((ConvertTo-DesktopRuntimeBashSingleQuoted "it's") -eq "'it'`"'`"'s'") "Bash single-quote transport"

$redacted = Protect-DesktopRuntimeLogText "token=not-for-logs"
Assert-Contract ($redacted -eq "token=[REDACTED]") "secret redaction"

$distro = Get-DesktopRuntimeDistroFromList @(
    "  NAME                              STATE           VERSION",
    "* $($configuration.distroId)       Stopped         2"
)
Assert-Contract ($distro.present -and $distro.version -eq "2") "owned distro list parsing"

$edgeMissing = Invoke-DesktopRuntimePreflight `
    -InstallationRoot $env:TEMP `
    -RequiredFreeBytes 0 `
    -EdgeResolver { return $null } `
    -WslExeAvailable $false
Assert-Contract ($edgeMissing.classification.failure_code -eq "wsl_missing" -and $edgeMissing.classification.edge_status -eq "not_required") "No Edge prerequisite"

$wslMissing = Invoke-DesktopRuntimePreflight `
    -InstallationRoot $env:TEMP `
    -RequiredFreeBytes 0 `
    -EdgeResolver { return "C:\fixture\msedge.exe" } `
    -WslExeAvailable $false
Assert-Contract ($wslMissing.classification.failure_code -eq "wsl_missing") "WSL prerequisite classification"

$runner = {
    param([string[]]$Arguments)
    $joined = $Arguments -join " "
    if ($joined -eq "--status") { return [pscustomobject]@{ exit_code=0; stdout=@("Default Version: 2"); stderr=@() } }
    if ($joined -eq "--version") { return [pscustomobject]@{ exit_code=0; stdout=@("WSL version: 2.5.9.0"); stderr=@() } }
    if ($joined -eq "--list --verbose") { return [pscustomobject]@{ exit_code=-1; stdout=@("No distributions installed"); stderr=@() } }
    if ($joined -eq "--list --quiet") { return [pscustomobject]@{ exit_code=0; stdout=@(); stderr=@() } }
    return [pscustomobject]@{ exit_code=1; stdout=@(); stderr=@("unexpected fixture command") }
}
$ready = Invoke-DesktopRuntimePreflight `
    -InstallationRoot $env:TEMP `
    -RequiredFreeBytes 0 `
    -CommandRunner $runner `
    -EdgeResolver { throw "Edge must not be probed" }
Assert-Contract ($ready.classification.status -eq "pass") "injectable ready preflight"
Assert-Contract ($ready.classification.distro_status -eq "absent") "absent runtime classification"

$disabledRunner = {
    param([string[]]$Arguments)
    [pscustomobject]@{ exit_code=1; stdout=@("Please enable the Virtual Machine Platform Windows feature"); stderr=@() }
}
$disabled = Invoke-DesktopRuntimePreflight -CommandRunner $disabledRunner -EdgeResolver { "C:\fixture\msedge.exe" } -DisabledFeatureResolver { $true }
Assert-Contract ($disabled.classification.failure_code -eq "wsl_features_disabled") "installed WSL launcher with disabled Virtual Machine Platform enters setup"
$virtualizationBlocked = Invoke-DesktopRuntimePreflight -CommandRunner $disabledRunner -EdgeResolver { "C:\fixture\msedge.exe" } -DisabledFeatureResolver { $false }
Assert-Contract ($virtualizationBlocked.classification.failure_code -eq "wsl2_virtualization_unavailable") "unavailable virtualization remains blocked without disabled-feature evidence"

$unsafe = Test-DesktopRuntimeInstallLocation -InstallationRoot ([IO.Path]::GetPathRoot($env:TEMP)) -RequiredFreeBytes 0
Assert-Contract ($unsafe.status -eq "pass") "local-volume storage classification"

[pscustomobject][ordered]@{
    status = "pass"
    powershell = $PSVersionTable.PSVersion.ToString()
    schema_version = $configuration.schemaVersion
    checks = 19
} | ConvertTo-Json -Compress
