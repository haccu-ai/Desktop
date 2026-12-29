param(
    [Parameter(Mandatory = $true)][ValidateSet("wsl_missing", "wsl_update_required", "wsl_features_disabled")][string]$RequestedFailureCode,
    [Parameter(Mandatory = $true)][string]$ResultPath,
    [string]$ModulePath = "",
    [ValidatePattern('^[a-f0-9]{32}$')][string]$ProgressId,
    [string]$OfflineRoot = ""
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version 3.0
$utf8NoBom = [Text.UTF8Encoding]::new($false)
if ([string]::IsNullOrWhiteSpace($ModulePath)) { $ModulePath = Join-Path $PSScriptRoot "DesktopWslRuntime.psm1" }

# Advertise the current command by object lifetime only. Never open a
# caller-supplied progress file with administrator privileges.
$script:stageEvent = $null
function Publish-PrerequisiteStage($Stage) {
    if (!$ProgressId) { return }
    if ($script:stageEvent) { $script:stageEvent.Dispose(); $script:stageEvent = $null }
    try {
        $script:stageEvent = [Threading.EventWaitHandle]::new($false, 'ManualReset', "Local\HACCU.Setup.$ProgressId.$Stage")
    } catch { } # Optional display only; never block prerequisite installation.
}

function Write-PrerequisiteResult {
    param([Parameter(Mandatory = $true)][object]$Value)
    $parent = Split-Path -Parent $ResultPath
    if (-not [string]::IsNullOrWhiteSpace($parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
    [IO.File]::WriteAllText($ResultPath, (($Value | ConvertTo-Json -Depth 12) + "`n"), $utf8NoBom)
}

$result = [ordered]@{
    schema_version = 1
    status = "fail"
    failure_code = $null
    detail = $null
    progress_id = $ProgressId
    requested_failure_code = $RequestedFailureCode
    commands = @()
}

try {
    Import-Module -Name $ModulePath -Force
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw "windows_prerequisite_elevation_required: Administrator approval is required to enable WSL2"
    }

    $commands = @()
    if ($OfflineRoot) {
        # Pin the bytes as well as checking Windows' trust in the publisher.
        # Use a private copy: removable media can change during verification.
        $pin = (Get-DesktopRuntimeConfiguration).wslInstaller
        # The inbox wsl.exe stub may report "update required" on a clean PC
        # with both features disabled. DISM is idempotent; do not skip it.
        foreach ($feature in @("Microsoft-Windows-Subsystem-Linux", "VirtualMachinePlatform")) {
            Publish-PrerequisiteStage $(if ($feature -eq "VirtualMachinePlatform") { "enablePlatform" } else { "enableWsl" })
            $step = Invoke-DesktopRuntimeNativeCommand -FilePath "dism.exe" -Arguments @("/online","/enable-feature","/featurename:$feature","/all","/norestart","/LimitAccess")
            $commands += ,$step
            if ($step.exit_code -notin @(0,3010)) { throw "windows_prerequisite_enable_failed: Cannot enable $feature offline" }
        }
        $featureRestart = @($commands | Where-Object { $_.exit_code -eq 3010 }).Count -gt 0
        $needsPackage = $RequestedFailureCode -ne "wsl_features_disabled"
        $result.offline_wsl_package_pending = $needsPackage
        if ($needsPackage -and -not $featureRestart) {
            # System32 is redirected for a 32-bit launcher, but not for the
            # native MSI service. Use an admin-owned path visible to both.
            $privateDir = Join-Path $env:ProgramW6432 ("MIRA-WSL-" + [Guid]::NewGuid().ToString("N"))
            New-Item -ItemType Directory -Path $privateDir -ErrorAction Stop | Out-Null
            $staged = Join-Path $privateDir ([Guid]::NewGuid().ToString("N") + ".msi")
            try {
                Copy-Item -LiteralPath (Join-Path $OfflineRoot $pin.file) -Destination $staged -ErrorAction Stop
                if ((Get-FileHash $staged -Algorithm SHA256).Hash -ne $pin.sha256 -or (Get-AuthenticodeSignature $staged).Status -ne "Valid") {
                    throw "windows_prerequisite_invalid: The offline WSL installer could not be verified"
                }
                Publish-PrerequisiteStage installWsl
                $install = Invoke-DesktopRuntimeNativeCommand -FilePath "msiexec.exe" -Arguments @("/i",$staged,"/quiet","/norestart")
                $commands += ,$install
                $result.offline_wsl_package_pending = $install.exit_code -notin @(0,1641,3010)
            } finally {
                Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue
                [IO.Directory]::Delete($privateDir)
            }
        }
    } elseif ($RequestedFailureCode -eq "wsl_update_required") {
        Publish-PrerequisiteStage updateWsl
        $update = Invoke-DesktopRuntimeWslCommand -ProgressId $ProgressId -Arguments @("--update", "--web-download")
        # Microsoft's default updater is independent of --web-download. Never retry a
        # cancellation, reboot, or offline install. Only the final outcome gates setup.
        $output = ((@($update.stdout) + @($update.stderr)) -join ' ').Replace([string][char]0, '')
        if ($update.exit_code -eq 1 -and $output -notmatch '0x800704c7|cancel(l)?ed|reboot|restart') {
            $result.commands += [ordered]@{ command=$update.command; exit_code=$update.exit_code; detail=(Get-WslFailureDetail $update) }
            $update = Invoke-DesktopRuntimeWslCommand -ProgressId $ProgressId -Arguments @("--update")
        }
        $commands += ,$update
    } elseif ($RequestedFailureCode -ne "wsl_features_disabled" -and $null -ne (Get-Command wsl.exe -ErrorAction SilentlyContinue)) {
        Publish-PrerequisiteStage installWsl
        $commands += ,(Invoke-DesktopRuntimeWslCommand -ProgressId $ProgressId -Arguments @("--install", "--no-distribution", "--web-download"))
    } else {
        Publish-PrerequisiteStage enableWsl
        $commands += ,(Invoke-DesktopRuntimeNativeCommand -FilePath "dism.exe" -Arguments @("/online", "/enable-feature", "/featurename:Microsoft-Windows-Subsystem-Linux", "/all", "/norestart"))
        Publish-PrerequisiteStage enablePlatform
        $commands += ,(Invoke-DesktopRuntimeNativeCommand -FilePath "dism.exe" -Arguments @("/online", "/enable-feature", "/featurename:VirtualMachinePlatform", "/all", "/norestart"))
    }

    $restartRequired = $false
    foreach ($command in $commands) {
        $result.commands += [ordered]@{ command=$command.command; exit_code=[int]$command.exit_code }
        $merged = ((@($command.stdout) + @($command.stderr)) -join "`n").Replace([string][char]0, "").ToLowerInvariant()
        if ([int]$command.exit_code -in @(1641, 3010) -or (-not $OfflineRoot -and $merged -match 'reboot|restart')) { $restartRequired = $true }
        if ([int]$command.exit_code -notin @(0, 1641, 3010)) {
            if ($command.command -like 'wsl.exe --update*') {
                $result.commands[-1].detail = Get-WslFailureDetail $command
                throw "windows_prerequisite_enable_failed: $($result.commands[-1].detail)"
            }
            throw "windows_prerequisite_enable_failed: $($command.command) returned Windows error $($command.exit_code)"
        }
    }

    if ($restartRequired -or (-not $OfflineRoot -and $RequestedFailureCode -in @("wsl_missing", "wsl_features_disabled"))) {
        $result.status = "restart_required"
        $result.failure_code = "wsl_reboot_required"
        $result.detail = "Restart Windows to finish enabling WSL2"
    } else {
        $result.status = "pass"
        $result.detail = "Windows WSL2 prerequisites are ready"
    }
} catch {
    $result.detail = $_.Exception.Message
    if ($null -ne (Get-Command Protect-DesktopRuntimeLogText -ErrorAction SilentlyContinue)) {
        $result.detail = Protect-DesktopRuntimeLogText $result.detail
    }
    if ($result.detail -match '^([a-z0-9_]+):') { $result.failure_code = $Matches[1] }
    else { $result.failure_code = "windows_prerequisite_enable_failed" }
}

# RunAs may use a different administrator who cannot write the owner's private logs.
try { Write-PrerequisiteResult ([pscustomobject]$result) }
catch { Write-Verbose 'Owner will record the prerequisite exit status' }
if ($result.status -eq "pass") { exit 0 }
if ($result.status -eq "restart_required") { exit 3 }
exit 1
