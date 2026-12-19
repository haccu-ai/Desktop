param(
    [string]$InstallationRoot = "",
    [string]$PackagePath = "",
    [string]$ResultPath = "",
    [switch]$OnNextLaunch
)

$ErrorActionPreference = "Stop"
if ($OnNextLaunch) {
    Import-Module (Join-Path $PSScriptRoot 'DesktopWslRuntime.psm1') -Force
    $operation = Enter-DesktopRuntimeOperation Repair
    try {
        $InstallationRoot = Get-DesktopRuntimeStorageRoot $InstallationRoot
        if (Test-Path -LiteralPath (Join-Path $InstallationRoot "installation.json") -PathType Leaf) {
            # Mark the repair even if closing needs user intervention.
            [IO.File]::WriteAllText((Join-Path $InstallationRoot "repair.pending"), "repair")
            Stop-DesktopRuntimeForUpdate $InstallationRoot -Interactive
        }
    } finally {
        Exit-DesktopRuntimeOperation $operation
    }
    exit 0
}
$installScript = Join-Path $PSScriptRoot "Install-DesktopRuntime.ps1"
$arguments = @{ InstallationRoot=$InstallationRoot; PackagePath=$PackagePath; ResultPath=$ResultPath }
& $installScript @arguments
exit $LASTEXITCODE
