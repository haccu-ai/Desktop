Set-StrictMode -Version 3.0

$script:DesktopRuntimeSchemaVersion = 1
$script:DesktopRuntimeModuleRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$script:DesktopRuntimeConfiguration = $null
$script:DesktopRuntimeUiCopy = $null

function Get-DesktopRuntimeConfiguration {
    param([string]$Path = "")

    if ([string]::IsNullOrWhiteSpace($Path) -and $null -ne $script:DesktopRuntimeConfiguration) {
        return $script:DesktopRuntimeConfiguration
    }
    if ([string]::IsNullOrWhiteSpace($Path)) {
        $Path = Join-Path $script:DesktopRuntimeModuleRoot "runtime-config.json"
    }
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "windows_runtime_configuration_missing: $Path"
    }
    $configuration = Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json
    if ([int]$configuration.schemaVersion -ne $script:DesktopRuntimeSchemaVersion) {
        throw "windows_runtime_configuration_invalid: unsupported schema"
    }
    foreach ($field in @("distroId", "runtimeUser", "markerPath", "packageRoot", "dataRoot")) {
        if ([string]::IsNullOrWhiteSpace(($configuration.$field -as [string]))) {
            throw "windows_runtime_configuration_invalid: missing $field"
        }
    }
    if (($configuration.distroId -as [string]) -notmatch '^[a-z0-9][a-z0-9-]{2,62}$') {
        throw "windows_runtime_configuration_invalid: unsafe distroId"
    }
    foreach ($field in @("markerPath", "packageRoot", "dataRoot")) {
        if (-not ($configuration.$field -as [string]).StartsWith("/")) {
            throw "windows_runtime_configuration_invalid: $field must be absolute"
        }
    }
    if ($configuration.packageRoot -cnotmatch '\A/opt/[a-z0-9][a-z0-9_-]*\z') {
        throw "windows_runtime_configuration_invalid: unsafe packageRoot"
    }
    $rootfs = $configuration.rootfs
    if ($null -eq $rootfs -or ($rootfs.url -as [string]) -notmatch '^https://releases\.ubuntu\.com/') {
        throw "windows_runtime_configuration_invalid: rootfs URL must use Canonical HTTPS"
    }
    if (($rootfs.sha256 -as [string]) -notmatch '^[a-f0-9]{64}$' -or [int64]$rootfs.bytes -le 0) {
        throw "windows_runtime_configuration_invalid: rootfs size or SHA-256"
    }
    if ([int64]$configuration.minimumInstallFreeBytes -le ([int64]$rootfs.bytes * 2)) {
        throw "windows_runtime_configuration_invalid: free-space reserve is too small"
    }
    $script:DesktopRuntimeConfiguration = $configuration
    return $configuration
}

function Get-DesktopRuntimeUiCopy {
    param([string]$Path = "")

    if ([string]::IsNullOrWhiteSpace($Path) -and $null -ne $script:DesktopRuntimeUiCopy) {
        return $script:DesktopRuntimeUiCopy
    }
    if ([string]::IsNullOrWhiteSpace($Path)) { $Path = Join-Path $script:DesktopRuntimeModuleRoot "ui-text.json" }
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw "windows_ui_copy_missing: $Path" }
    $copy = Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
    foreach ($section in @("common", "windowsSetup", "windowsData")) {
        if ($null -eq $copy.PSObject.Properties[$section]) { throw "windows_ui_copy_invalid: missing $section" }
    }
    $script:DesktopRuntimeUiCopy = $copy
    return $copy
}

function Format-DesktopRuntimeUiCopy {
    param(
        [Parameter(Mandatory = $true)][string]$Key,
        [System.Collections.IDictionary]$Variables = $null,
        [string]$Path = ""
    )

    $value = Get-DesktopRuntimeUiCopy -Path $Path
    foreach ($segment in $Key.Split(".")) {
        $property = $value.PSObject.Properties[$segment]
        if ($null -eq $property) { throw "windows_ui_copy_missing_key: $Key" }
        $value = $property.Value
    }
    if ($value -isnot [string] -or [string]::IsNullOrWhiteSpace($value)) { throw "windows_ui_copy_missing_key: $Key" }
    $rendered = $value
    if ($null -ne $Variables) {
        foreach ($name in $Variables.Keys) { $rendered = $rendered.Replace("{$name}", ($Variables[$name] -as [string])) }
    }
    return $rendered
}

function ConvertTo-DesktopRuntimeLineArray {
    param([object]$Value)

    if ($null -eq $Value) { return @() }
    if ($Value -is [array]) {
        return @($Value | ForEach-Object { ($_ -as [string]) -replace [char]0, "" })
    }
    return @((($Value -as [string]) -replace [char]0, ""))
}

function ConvertTo-DesktopRuntimeShellPayloadBase64 {
    param([Parameter(Mandatory = $true)][AllowEmptyString()][string]$ScriptText)

    $lfText = $ScriptText.Replace("`r`n", "`n").Replace("`r", "`n")
    return [Convert]::ToBase64String([System.Text.UTF8Encoding]::new($false).GetBytes($lfText))
}

function ConvertTo-DesktopRuntimeBashSingleQuoted {
    param([Parameter(Mandatory = $true)][AllowEmptyString()][string]$Value)
    $embeddedQuote = "'" + '"' + "'" + '"' + "'"
    return "'" + $Value.Replace("'", $embeddedQuote) + "'"
}

function ConvertTo-DesktopRuntimeLinuxPath {
    param([Parameter(Mandatory = $true)][string]$WindowsPath)

    $full = [IO.Path]::GetFullPath($WindowsPath)
    if ($full.StartsWith("\\")) { throw "windows_path_unsupported: network paths cannot be mounted into the private runtime" }
    if ($full -notmatch '^([A-Za-z]):\\(.*)$') { throw "windows_path_unsupported: expected an absolute local Windows path" }
    $drive = $Matches[1].ToLowerInvariant()
    $tail = $Matches[2].Replace("\", "/")
    return "/mnt/$drive/$tail"
}

function Protect-DesktopRuntimeLogText {
    param([string]$Text)

    if ($null -eq $Text) { return "" }
    $redacted = $Text
    $redacted = $redacted -replace '(?i)(password|token|secret|client_secret|access_token|refresh_token)(\s*[:=]\s*)\S+', '$1$2[REDACTED]'
    $redacted = $redacted -replace '(?i)BEGIN [A-Z ]*PRIVATE KEY[\s\S]*?END [A-Z ]*PRIVATE KEY', '[REDACTED_PRIVATE_KEY]'
    return $redacted
}

function ConvertTo-DesktopRuntimeArgumentString {
    param([string[]]$Arguments)

    $parts = @()
    foreach ($argument in $Arguments) {
        if ($null -eq $argument) { $parts += '""'; continue }
        if ($argument -notmatch '[\s"]') { $parts += $argument; continue }
        $builder = [System.Text.StringBuilder]::new()
        [void]$builder.Append('"')
        $backslashes = 0
        foreach ($character in $argument.ToCharArray()) {
            if ($character -eq '\') { $backslashes += 1; continue }
            if ($character -eq '"') {
                [void]$builder.Append('\' * ($backslashes * 2 + 1))
                [void]$builder.Append('"')
                $backslashes = 0
                continue
            }
            if ($backslashes -gt 0) { [void]$builder.Append('\' * $backslashes); $backslashes = 0 }
            [void]$builder.Append($character)
        }
        if ($backslashes -gt 0) { [void]$builder.Append('\' * ($backslashes * 2)) }
        [void]$builder.Append('"')
        $parts += $builder.ToString()
    }
    return ($parts -join " ")
}

function New-DesktopRuntimeCommandResult {
    param([string]$Command, [int]$ExitCode, [object]$Stdout = @(), [object]$Stderr = @())

    return [pscustomobject][ordered]@{
        command = Protect-DesktopRuntimeLogText $Command
        exit_code = $ExitCode
        stdout = @(ConvertTo-DesktopRuntimeLineArray $Stdout | ForEach-Object { Protect-DesktopRuntimeLogText $_ })
        stderr = @(ConvertTo-DesktopRuntimeLineArray $Stderr | ForEach-Object { Protect-DesktopRuntimeLogText $_ })
    }
}

# This is optional telemetry, never a prerequisite or a writable path from the UI.
function Wait-DesktopUpdaterActivity($Process, $ProgressId) {
    $map = $view = $null
    try {
        $map = [IO.MemoryMappedFiles.MemoryMappedFile]::CreateNew("Local\HACCU.Setup.$ProgressId.IO", 16)
        $view = $map.CreateViewAccessor()
        while (!$Process.WaitForExit(1000)) {
            $row = Get-CimInstance Win32_Process -Filter "ProcessId = $($Process.Id)" -Property ReadTransferCount,WriteTransferCount -OperationTimeoutSec 2 -ErrorAction Stop
            if (!$row -or $Process.HasExited) { break }
            $view.Write(0, [long]$row.ReadTransferCount)
            $view.Write(8, [long]$row.WriteTransferCount)
        }
    } catch { } finally {
        if ($view) { $view.Dispose() }
        if ($map) { $map.Dispose() }
    }
}

function Invoke-DesktopRuntimeNativeCommand {
    param([Parameter(Mandatory = $true)][string]$FilePath, [string[]]$Arguments = @(), [int]$TimeoutMs = 0, [string]$ProgressId)

    $startInfo = [System.Diagnostics.ProcessStartInfo]::new()
    $startInfo.FileName = $FilePath
    $startInfo.Arguments = ConvertTo-DesktopRuntimeArgumentString $Arguments
    $startInfo.UseShellExecute = $false
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $startInfo.CreateNoWindow = $true
    $process = [System.Diagnostics.Process]::new()
    $process.StartInfo = $startInfo
    [void]$process.Start()
    $stdoutRead = $process.StandardOutput.ReadToEndAsync()
    $stderrRead = $process.StandardError.ReadToEndAsync()
    # A process can exit while another process still holds a redirected pipe.
    # Both streams must finish within the same probe budget as the process.
    if ($TimeoutMs) {
        $clock = [Diagnostics.Stopwatch]::StartNew()
        $exited = $process.WaitForExit($TimeoutMs)
        $remaining = [Math]::Max(0, $TimeoutMs - [int]$clock.ElapsedMilliseconds)
    }
    if ($TimeoutMs -and (!$exited -or ![Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($stdoutRead,$stderrRead), $remaining))) {
        # Only a read-only setup probe opts in. Never terminate a WSL service, distro or installer.
        try { if (!$process.HasExited) { $process.Kill() } } finally { $process.Dispose() }
        return New-DesktopRuntimeCommandResult -Command "$FilePath $($startInfo.Arguments)" -ExitCode -1 -Stderr @("probe_timeout")
    }
    if (!$TimeoutMs -and $ProgressId -cmatch '^[a-f0-9]{32}$') { Wait-DesktopUpdaterActivity $process $ProgressId }
    if (!$TimeoutMs) { $process.WaitForExit() }
    $stdout = $stdoutRead.GetAwaiter().GetResult()
    $stderr = $stderrRead.GetAwaiter().GetResult()
    return New-DesktopRuntimeCommandResult `
        -Command ("$FilePath " + $startInfo.Arguments).Trim() `
        -ExitCode $process.ExitCode `
        -Stdout ($stdout -split "`r?`n" | Where-Object { $_ -ne "" }) `
        -Stderr ($stderr -split "`r?`n" | Where-Object { $_ -ne "" })
}

function ConvertTo-DesktopRuntimeCommandResult {
    param([object]$Result, [string]$Command)

    if ($null -eq $Result) { return New-DesktopRuntimeCommandResult -Command $Command -ExitCode 1 -Stderr @("runner returned null") }
    $exitCode = if ($null -ne $Result.exit_code) { [int]$Result.exit_code } elseif ($null -ne $Result.ExitCode) { [int]$Result.ExitCode } else { 0 }
    $stdout = if ($null -ne $Result.stdout) { $Result.stdout } elseif ($null -ne $Result.Stdout) { $Result.Stdout } else { @() }
    $stderr = if ($null -ne $Result.stderr) { $Result.stderr } elseif ($null -ne $Result.Stderr) { $Result.Stderr } else { @() }
    return New-DesktopRuntimeCommandResult -Command $Command -ExitCode $exitCode -Stdout $stdout -Stderr $stderr
}

function Invoke-DesktopRuntimeWslCommand {
    param([string[]]$Arguments = @(), [scriptblock]$CommandRunner = $null, [switch]$SetupProbe, [string]$ProgressId)

    $command = ("wsl.exe " + (ConvertTo-DesktopRuntimeArgumentString $Arguments)).Trim()
    if ($null -ne $CommandRunner) {
        return ConvertTo-DesktopRuntimeCommandResult -Result (& $CommandRunner -Arguments $Arguments) -Command $command
    }
    if ($SetupProbe) {
        # Only the ownership read may cold-start the guest.
        $limit = if ($Arguments[0] -eq "-d") { 60000 } else { 10000 }
        $read = Invoke-DesktopRuntimeNativeCommand -FilePath "wsl.exe" -Arguments $Arguments -TimeoutMs $limit
        if ("probe_timeout" -in $read.stderr -and ($Arguments[0] -ne "--version" -or (Get-Service WslService -ErrorAction SilentlyContinue))) {
            throw "wsl_probe_timeout: wsl.exe $($Arguments[0]) did not respond"
        }
        return $read
    }
    return Invoke-DesktopRuntimeNativeCommand -FilePath "wsl.exe" -Arguments $Arguments -ProgressId $ProgressId
}

function Get-DesktopRuntimeDistroFromList {
    param([object]$ListLines)

    $configuration = Get-DesktopRuntimeConfiguration
    $state = [ordered]@{ name = $configuration.distroId; present = $false; version = $null }
    $escaped = [regex]::Escape($configuration.distroId)
    foreach ($line in (ConvertTo-DesktopRuntimeLineArray $ListLines)) {
        $clean = (($line -replace [char]0, "").Trim() -replace '^\*\s*', '')
        if ($clean -match "^$escaped\s+\S+\s+(\d+)$") { $state.present = $true; $state.version = $Matches[1] }
    }
    return [pscustomobject]$state
}

function Test-DesktopRuntimeOwnershipMarkerJson {
    param([string]$JsonText)

    if ([string]::IsNullOrWhiteSpace($JsonText)) { return $false }
    $configuration = Get-DesktopRuntimeConfiguration
    try {
        $marker = $JsonText.Replace([string][char]0, "").Trim() | ConvertFrom-Json
        if ([int]$marker.schema_version -ne $script:DesktopRuntimeSchemaVersion) { return $false }
        if ($marker.distro_id -ne $configuration.distroId) { return $false }
        if (($marker.rootfs_sha256 -as [string]) -notmatch '^[a-fA-F0-9]{64}$') { return $false }
        if (($marker.installation_id -as [string]) -notmatch '^[a-fA-F0-9-]{32,36}$') { return $false }
        if (($marker.installation_root_hash -as [string]) -notmatch '^[a-fA-F0-9]{64}$') { return $false }
        if ($marker.data_root -ne $configuration.dataRoot) { return $false }
        foreach ($field in @("package_release", "created_at_utc")) {
            if ([string]::IsNullOrWhiteSpace(($marker.$field -as [string]))) { return $false }
        }
        $parsed = [DateTimeOffset]::MinValue
        return [DateTimeOffset]::TryParseExact(($marker.created_at_utc -as [string]), "yyyy-MM-ddTHH:mm:ssZ", [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$parsed)
    } catch { return $false }
}

function Get-DesktopRuntimeDistroStatus {
    param([scriptblock]$CommandRunner = $null, [switch]$SetupProbe)

    $configuration = Get-DesktopRuntimeConfiguration
    $list = Invoke-DesktopRuntimeWslCommand -Arguments @("--list", "--verbose") -CommandRunner $CommandRunner -SetupProbe:$SetupProbe
    # On a fresh WSL install the verbose list can exit -1 with localized
    # instructions. Only a successful, empty names-only list confirms absence.
    if ($list.exit_code -ne 0) {
        $names = Invoke-DesktopRuntimeWslCommand -Arguments @("--list", "--quiet") -CommandRunner $CommandRunner -SetupProbe:$SetupProbe
        $output = ((@($names.stdout) + @($names.stderr)) -join "").Replace([string][char]0, "")
        if ($names.exit_code -eq 0 -and [string]::IsNullOrWhiteSpace($output)) { $list = $names }
    }
    $distro = Get-DesktopRuntimeDistroFromList -ListLines $list.stdout
    $status = [ordered]@{
        list = $list
        distro = [ordered]@{ name=$configuration.distroId; present=[bool]$distro.present; version=$distro.version; ownership_marker_present=$false; ownership_marker_json=$null; ownership_marker_error=$null }
    }
    if ($distro.present -and (!$SetupProbe -or $list.exit_code -eq 0)) {
        $marker = Invoke-DesktopRuntimeWslCommand -Arguments @("-d", $configuration.distroId, "-u", "root", "--", "sh", "-c", "test -f '$($configuration.markerPath)' && cat '$($configuration.markerPath)'") -CommandRunner $CommandRunner -SetupProbe:$SetupProbe
        if ($marker.exit_code -eq 0) {
            $status.distro.ownership_marker_present = $true
            $status.distro.ownership_marker_json = (($marker.stdout | ForEach-Object { $_ -as [string] }) -join "`n")
        } else {
            $status.distro.ownership_marker_error = ((@($marker.stdout) + @($marker.stderr)) -join "`n")
        }
    }
    return [pscustomobject]$status
}

# Keep command diagnostics separate from user histories and distribution lists.
function Get-WslFailureDetail {
    param($Command)
    $output = @($Command.stdout)
    if ($Command.command -like 'wsl.exe --list*') {
        $output = @($output | Where-Object { $_ -notmatch '\s+[12]\s*$' })
    }
    $lines = ($output + @($Command.stderr)) -join ' '
    $text = Protect-DesktopRuntimeLogText (($lines -replace '\x00','') -replace '\s+', ' ').Trim()
    $text = $text -replace '(?i)(authorization|proxy-authorization|cookie)\s*[:=].*', '[...]'
    $text = $text -replace '(?i)https?://\S+|[a-z]:\\users\\[^\\]+|\x1b\[[0-9;]*[a-z]', '[...]'
    if ($text.Length -gt 512) { $text = $text.Substring($text.Length - 512) }
    return ("$($Command.command) ($($Command.exit_code)) " + $text).Trim()
}

function New-DesktopRuntimeClassification {
    param([string]$Status, [string]$FailureCode, [string]$WslStatus, [string]$DistroStatus, [string]$EdgeStatus, [string]$StorageStatus, [string]$Detail)

    return [pscustomobject][ordered]@{
        status=$Status
        failure_code=if([string]::IsNullOrWhiteSpace($FailureCode)){$null}else{$FailureCode}
        wsl_status=$WslStatus
        distro_status=$DistroStatus
        edge_status="not_required"
        storage_status=$StorageStatus
        detail=$Detail
    }
}

function Invoke-DesktopRuntimePreflight {
    param(
        [string]$InstallationRoot = "",
        [Nullable[int64]]$RequiredFreeBytes = $null,
        [scriptblock]$CommandRunner = $null,
        [Nullable[bool]]$WslExeAvailable = $null,
        [scriptblock]$DisabledFeatureResolver = $null,
        [scriptblock]$InboxResolver = $null,
        [switch]$SetupProbe, [string]$ProgressPath = ""
    )

    function Get-DesktopPlatformBlock {
        $disabled = if ($null -ne $DisabledFeatureResolver) {
            [bool](& $DisabledFeatureResolver)
        } elseif ($null -eq $CommandRunner) {
            try {
                $vmp = Get-CimInstance Win32_OptionalFeature -Filter "Name='VirtualMachinePlatform'" -ErrorAction Stop
                $null -ne $vmp -and $vmp.InstallState -eq 2
            } catch { $false }
        } else { $false }
        if ($disabled) { New-DesktopRuntimeClassification "blocked" "wsl_features_disabled" "missing" "not_run" "pass" "pass" "Enable Windows Subsystem for Linux and Virtual Machine Platform to continue" }
    }
    if ($ProgressPath) { [IO.File]::WriteAllText($ProgressPath,"checkingWindows") }
    $configuration = Get-DesktopRuntimeConfiguration
    $result = [ordered]@{ schema_version=$script:DesktopRuntimeSchemaVersion; wsl_exe=$false; edge_path=$null; storage=$null; status=$null; version=$null; list=$null; distro=$null; classification=$null }
    if (-not [string]::IsNullOrWhiteSpace($InstallationRoot)) {
        $storage = Test-DesktopRuntimeInstallLocation -InstallationRoot $InstallationRoot -RequiredFreeBytes $RequiredFreeBytes
        $result.storage = $storage
        if ($storage.status -ne "pass") {
            $result.classification = New-DesktopRuntimeClassification -Status $storage.status -FailureCode $storage.failure_code -WslStatus "not_run" -DistroStatus "not_run" -EdgeStatus "pass" -StorageStatus $storage.status -Detail $storage.detail
            return [pscustomobject]$result
        }
    }
    $available = if ($null -ne $WslExeAvailable) { [bool]$WslExeAvailable } elseif ($null -ne $CommandRunner) { $true } else { $null -ne (Get-Command wsl.exe -ErrorAction SilentlyContinue) }
    if (-not $available) {
        $result.classification = New-DesktopRuntimeClassification -Status "blocked" -FailureCode "wsl_missing" -WslStatus "missing" -DistroStatus "not_run" -EdgeStatus "pass" -StorageStatus "pass" -Detail "WSL is not installed"
        return [pscustomobject]$result
    }
    $result.wsl_exe = $true
    $inbox = if ($InboxResolver) { & $InboxResolver } elseif (!$CommandRunner) {
        try { !(Get-Service -ErrorAction Stop | Where-Object Name -eq 'WslService') } catch { $null }
    }
    # Even --version can spawn a separate interactive updater from the Windows
    # inbox client. Do not execute it until the user has approved installation.
    # A supplied runner is the isolated command simulator, never Windows.
    if ($SetupProbe -and !$CommandRunner -and $null -eq $inbox) {
        $result.classification = New-DesktopRuntimeClassification 'blocked' 'wsl_probe_failed' 'blocked' 'not_run' 'pass' 'pass' 'Cannot determine WslService registration'
        return [pscustomobject]$result
    }
    if ($SetupProbe -and !$CommandRunner -and $inbox) {
        $result.classification = Get-DesktopPlatformBlock
        if (!$result.classification) {
            $result.classification = New-DesktopRuntimeClassification 'blocked' 'wsl_update_required' 'missing' 'not_run' 'pass' 'pass' 'Windows inbox WSL client without WslService'
        }
        return [pscustomobject]$result
    }
    # Bound only setup's read-only probes. Never infer absence from a failed
    # version/list command, and never time-limit imports, updates or installation.
    if (!$SetupProbe) { $status = Invoke-DesktopRuntimeWslCommand -Arguments @("--status") -CommandRunner $CommandRunner -SetupProbe:$SetupProbe }
    $version = Invoke-DesktopRuntimeWslCommand -Arguments @("--version") -CommandRunner $CommandRunner -SetupProbe:$SetupProbe
    $result.version = $version
    $stub = $SetupProbe -and $version.exit_code -ne 0
    $lines = @($version.stdout) + @($version.stderr)
    if (!$stub) {
        if ($SetupProbe) { $status = Invoke-DesktopRuntimeWslCommand -Arguments @("--status") -CommandRunner $CommandRunner -SetupProbe:$SetupProbe }
        if ($ProgressPath) { [IO.File]::WriteAllText($ProgressPath,"checkingExisting") }
        $distroStatus = Get-DesktopRuntimeDistroStatus -CommandRunner $CommandRunner -SetupProbe:$SetupProbe
        $result.status=$status; $result.list=$distroStatus.list; $result.distro=$distroStatus.distro
        $lines += @($status.stdout)+@($status.stderr)+@($distroStatus.list.stdout)+@($distroStatus.list.stderr)+@($distroStatus.distro.ownership_marker_error)
    }
    $merged = ($lines -join "`n").Replace([string][char]0, "").ToLowerInvariant()
    if ($merged -match 'reboot|restart') { $result.classification=New-DesktopRuntimeClassification "blocked" "wsl_reboot_required" "blocked" "not_run" "pass" "pass" "Restart Windows to finish enabling WSL"; return [pscustomobject]$result }
    if ($stub -or $merged -match 'virtualization|virtual machine platform|hyper-v|hypervisor') {
        # wsl.exe can already exist even when Windows has disabled WSL2.
        # Win32_OptionalFeature is readable without elevating the launcher.
        $result.classification = Get-DesktopPlatformBlock
        if ($result.classification) { return [pscustomobject]$result }
    }
    if ($merged -match 'virtualization|virtual machine platform|hyper-v|hypervisor') { $result.classification=New-DesktopRuntimeClassification "blocked" "wsl2_virtualization_unavailable" "blocked" "not_run" "pass" "pass" "WSL2 virtualization is unavailable"; return [pscustomobject]$result }
    if ($version.exit_code -ne 0 -or $distroStatus.list.exit_code -ne 0) {
        $failed = if ($version.exit_code -ne 0) { $version } else { $distroStatus.list }
        $code = 'wsl_probe_failed'
        if ($version.exit_code -ne 0) {
            # Only the inbox client without the modern service needs bootstrapping.
            # Failed service enumeration, a list failure or a modern client are not upgrade evidence.
            if ($inbox -and $version.exit_code -notin @(5, 1223) -and $merged -notmatch '0x80070005|access denied|access is denied') { $code = 'wsl_update_required' }
        }
        $result.classification = New-DesktopRuntimeClassification 'blocked' $code 'blocked' 'not_run' 'pass' 'pass' (Get-WslFailureDetail $failed)
        return [pscustomobject]$result
    }
    if ($result.distro.present -and $result.distro.version -ne "2") { $result.classification=New-DesktopRuntimeClassification "fail" "wsl1_rejected" "pass" "wsl1_rejected" "pass" "pass" "The application-owned distribution must use WSL2"; return [pscustomobject]$result }
    if ($result.distro.present -and (-not $result.distro.ownership_marker_present -or -not (Test-DesktopRuntimeOwnershipMarkerJson $result.distro.ownership_marker_json))) { $result.classification=New-DesktopRuntimeClassification "fail" "wsl_distro_conflict" "pass" "conflict" "pass" "pass" "An unowned or invalid distribution already uses the runtime identifier"; return [pscustomobject]$result }
    $distroState = if($result.distro.present){"owned"}else{"absent"}
    $result.classification=New-DesktopRuntimeClassification "pass" "" "pass" $distroState "pass" "pass" "Windows runtime preflight passed"
    return [pscustomobject]$result
}

function Test-DesktopRuntimeRootfsFile {
    param([Parameter(Mandatory = $true)][string]$Path)

    $configuration = Get-DesktopRuntimeConfiguration
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return [pscustomobject]@{ status="fail"; failure_code="wsl_rootfs_missing"; detail="Root filesystem download is missing" } }
    $file = Get-Item -LiteralPath $Path
    if ([int64]$file.Length -ne [int64]$configuration.rootfs.bytes) { return [pscustomobject]@{ status="fail"; failure_code="wsl_rootfs_size_mismatch"; detail="Root filesystem size does not match its pinned record" } }
    $hash=(Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($hash -ne $configuration.rootfs.sha256) { return [pscustomobject]@{ status="fail"; failure_code="wsl_rootfs_checksum_mismatch"; detail="Root filesystem checksum does not match its pinned record" } }
    return [pscustomobject]@{ status="pass"; failure_code=$null; detail="Root filesystem is verified"; sha256=$hash; bytes=[int64]$file.Length }
}

# Windows PowerShell 5.1 has no built-in retry for a manually streamed
# response. Only retry the request/read, never local writes or integrity checks.
function Receive-DesktopRootfs($configuration, $partial, $ProgressPath) {
    $expected = [long]$configuration.rootfs.bytes
    $origin = [uri]$configuration.rootfs.url
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        $offset = 0L
        if (Test-Path -LiteralPath $partial) {
            $prior = Get-Item -LiteralPath $partial -Force -ErrorAction Stop
            if ($prior.PSIsContainer -or $prior.LinkType -or ($prior.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unsafe partial file' }
            $offset = $prior.Length
            if ($offset -eq $expected -and (Test-DesktopRuntimeRootfsFile $partial).status -eq 'pass') { return }
            if (!$offset -or $offset -ge $expected) { [IO.File]::Delete($partial); $offset = 0L }
        }
        $network = $false
        try {
            $request = [Net.WebRequest]::Create($configuration.rootfs.url)
            $request.Timeout = $request.ReadWriteTimeout = 120000
            if ($offset) {
                $request.AddRange([long]$offset)
                [IO.File]::WriteAllText($ProgressPath,"downloadingUbuntu|$offset|")
            }
            $network = $true
            $response = $request.GetResponse()
            $network = $false
            try {
                if ($response.ResponseUri.GetLeftPart([UriPartial]::Authority) -ne $origin.GetLeftPart([UriPartial]::Authority)) { throw 'Unexpected Ubuntu download origin' }
                if ([int]$response.StatusCode -eq 206) {
                    if (!$offset -or $response.Headers['Content-Range'] -ne "bytes $offset-$($expected-1)/$expected") { throw 'Unexpected Ubuntu download range' }
                } elseif ([int]$response.StatusCode -eq 200) {
                    # Server ignored Range: never append the whole file to a prefix.
                    if ($offset) { [IO.File]::Delete($partial); $offset = 0L }
                } else { throw 'Unexpected Ubuntu download status' }
                if ($response.ContentLength -ge 0 -and $response.ContentLength -ne ($expected - $offset)) { throw "Unexpected Ubuntu download length" }
                $stream = $response.GetResponseStream()
                $mode = if ($offset) { 'Append' } else { 'CreateNew' }
                $file = [IO.File]::Open($partial, $mode, "Write", "None")
                try {
                    if ($file.Position -ne $offset) { throw 'Ubuntu partial file changed' }
                    $buffer = [byte[]]::new(131072)
                    $pulse = [Diagnostics.Stopwatch]::StartNew()
                    while ($true) {
                        $network = $true
                        $count = $stream.Read($buffer,0,$buffer.Length)
                        if (!$count -and $file.Position -lt $expected) { throw [IO.EndOfStreamException]::new('Ubuntu transfer interrupted') }
                        $network = $false
                        if (!$count) { break }
                        if ($file.Position + $count -gt $expected) { throw "Ubuntu download exceeds pinned size" }
                        $file.Write($buffer,0,$count)
                        if ($pulse.ElapsedMilliseconds -ge 500 -or $file.Position -eq $expected) {
                            [IO.File]::WriteAllText($ProgressPath,"downloadingUbuntu|$($file.Position)|")
                            $pulse.Restart()
                        }
                    }
                } finally { $file.Dispose() }
            } finally { $response.Dispose() }
            return
        } catch {
            if (!$network) { throw }
            $reason = $_.Exception
            while ($reason.InnerException -and $reason -isnot [Net.WebException]) { $reason = $reason.InnerException }
            if ($reason -is [Net.WebException]) {
                if ($reason.Status -eq 'ProtocolError' -and $reason.Response) {
                    try { $status = [int]$reason.Response.StatusCode } finally { $reason.Response.Dispose() }
                    if ($status -notin 408,429,500,502,503,504) { throw }
                } elseif ($reason.Status -notin 'Timeout','ConnectionClosed','ConnectFailure','ReceiveFailure','KeepAliveFailure','NameResolutionFailure','SendFailure') { throw }
            } elseif ($reason -isnot [IO.IOException] -and $reason -isnot [Net.Sockets.SocketException] -and $reason -isnot [TimeoutException]) { throw }
            if ($attempt -eq 3) { throw "wsl_rootfs_transport_failed: $($_.Exception.Message)" }

            Start-Sleep -Seconds $attempt
        }
    }
}

function Get-DesktopRuntimeRootfs {
    param([Parameter(Mandatory = $true)][string]$CacheDirectory, [string]$ProgressPath = "")

    $configuration = Get-DesktopRuntimeConfiguration
    New-Item -ItemType Directory -Path $CacheDirectory -Force | Out-Null
    $target=Join-Path $CacheDirectory $configuration.rootfs.file
    if ($ProgressPath -and (Test-Path -LiteralPath $target)) { [IO.File]::WriteAllText($ProgressPath,"verifyingUbuntu") }
    $verified=Test-DesktopRuntimeRootfsFile $target
    if ($verified.status -eq "pass") { return [pscustomobject]@{ status="pass"; path=$target; downloaded=$false; verification=$verified } }
    $partial="$target.partial"
    if (!$ProgressPath) { Remove-Item -LiteralPath $partial -Force -ErrorAction SilentlyContinue }
    try {
        if ($ProgressPath) {
            # A setup transfer must die with its worker. A persistent BITS job can
            # leave unowned BIT*.tmp siblings which the storage guard rightly rejects.
            [IO.File]::WriteAllText($ProgressPath,"downloadingUbuntu")
            Receive-DesktopRootfs $configuration $partial $ProgressPath
            [IO.File]::WriteAllText($ProgressPath,"verifyingUbuntu")
        } elseif (Get-Command Start-BitsTransfer -ErrorAction SilentlyContinue) {
            Start-BitsTransfer -Source $configuration.rootfs.url -Destination $partial -ErrorAction Stop
        } else {
            $ProgressPreference = "SilentlyContinue"
            Invoke-WebRequest -Uri $configuration.rootfs.url -OutFile $partial -UseBasicParsing -ErrorAction Stop
        }
        $partialVerification=Test-DesktopRuntimeRootfsFile $partial
        if ($partialVerification.status -ne "pass") { throw "$($partialVerification.failure_code): $($partialVerification.detail)" }
        Move-Item -LiteralPath $partial -Destination $target -Force
        return [pscustomobject]@{ status="pass"; path=$target; downloaded=$true; verification=$partialVerification }
    } catch {
        $code = if ($_.Exception.Message.StartsWith('wsl_rootfs_transport_failed:')) { 'wsl_rootfs_transport_failed' } else { 'wsl_rootfs_download_failed' }
        if ($code -ne 'wsl_rootfs_transport_failed' -and [IO.File]::Exists($partial)) {
            Remove-Item -LiteralPath $partial -Force -ErrorAction SilentlyContinue
        }
        return [pscustomobject]@{ status="fail"; failure_code=$code; detail=(Protect-DesktopRuntimeLogText $_.Exception.Message) }
    }
}

function Get-DesktopRuntimeInstallationRootHash {
    param([Parameter(Mandatory = $true)][string]$InstallationRoot)
    $canonical=[IO.Path]::GetFullPath($InstallationRoot).TrimEnd('\').ToLowerInvariant()
    $sha=[Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash([Text.UTF8Encoding]::new($false).GetBytes($canonical)))).Replace("-","").ToLowerInvariant() }
    finally { $sha.Dispose() }
}

function New-DesktopRuntimeOwnershipMarker {
    param([Parameter(Mandatory = $true)][string]$RootfsSha256, [Parameter(Mandatory = $true)][string]$PackageRelease, [Parameter(Mandatory = $true)][string]$InstallationId, [Parameter(Mandatory = $true)][string]$InstallationRoot)
    $configuration=Get-DesktopRuntimeConfiguration
    return [ordered]@{ schema_version=$script:DesktopRuntimeSchemaVersion; distro_id=$configuration.distroId; rootfs_sha256=$RootfsSha256; package_release=$PackageRelease; installation_id=$InstallationId; installation_root_hash=(Get-DesktopRuntimeInstallationRootHash $InstallationRoot); data_root=$configuration.dataRoot; created_at_utc=[DateTime]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ") }
}

function Write-DesktopRuntimeOwnershipMarker {
    param([Parameter(Mandatory = $true)][System.Collections.IDictionary]$Marker, [scriptblock]$CommandRunner = $null)
    $configuration=Get-DesktopRuntimeConfiguration
    $json=$Marker | ConvertTo-Json -Compress
    $base64=[Convert]::ToBase64String([Text.UTF8Encoding]::new($false).GetBytes($json))
    $parent=$configuration.markerPath.Substring(0,$configuration.markerPath.LastIndexOf('/'))
    $scriptText="umask 022; mkdir -p '$parent'; printf '%s' '$base64' | base64 -d > '$($configuration.markerPath)'; chmod 0644 '$($configuration.markerPath)'"
    return Invoke-DesktopRuntimeWslCommand -Arguments @("-d",$configuration.distroId,"-u","root","--","sh","-lc",$scriptText) -CommandRunner $CommandRunner
}

function Import-DesktopRuntimeDistribution {
    param([string]$RootfsPath, [Parameter(Mandatory = $true)][string]$ImportDirectory, [Parameter(Mandatory = $true)][string]$PackageRelease, [Parameter(Mandatory = $true)][string]$InstallationId, [scriptblock]$CommandRunner = $null, [string]$CacheDirectory = "", [scriptblock]$OnImported = $null, [string]$ProgressPath = "")
    $configuration=Get-DesktopRuntimeConfiguration
    $preflight=Invoke-DesktopRuntimePreflight -InstallationRoot $ImportDirectory -RequiredFreeBytes 0 -CommandRunner $CommandRunner -SetupProbe:([bool]$ProgressPath)
    if($preflight.classification.status -ne "pass"){ return [pscustomobject]@{status=$preflight.classification.status;failure_code=$preflight.classification.failure_code;detail=$preflight.classification.detail} }
    $full=[IO.Path]::GetFullPath($ImportDirectory)
    if($full -eq [IO.Path]::GetPathRoot($full)){ return [pscustomobject]@{status="fail";failure_code="wsl_import_location_unsafe";detail="The distribution import location cannot be a drive root"} }
    if($preflight.classification.distro_status -eq "owned"){
        $marker = $preflight.distro.ownership_marker_json | ConvertFrom-Json
        $expectedRootHash = Get-DesktopRuntimeInstallationRootHash $full
        if ($marker.installation_root_hash -ne $expectedRootHash) {
            return [pscustomobject]@{status="fail";failure_code="wsl_distro_installation_mismatch";detail="The owned WSL2 runtime belongs to a different installation location"}
        }
        return [pscustomobject]@{status="pass";detail="Owned WSL2 distribution is already present";created=$false;installation_id=$marker.installation_id}
    }
    if(Test-Path -LiteralPath $full){ if(@(Get-ChildItem -LiteralPath $full -Force).Count -gt 0){ return [pscustomobject]@{status="fail";failure_code="wsl_import_location_not_empty";detail="The selected runtime directory already contains files"} } }
    else { New-Item -ItemType Directory -Path $full -Force | Out-Null }
    $downloaded = $false
    if ($RootfsPath) {
        if ($ProgressPath) { [IO.File]::WriteAllText($ProgressPath,"verifyingUbuntu") }
        $verified = Test-DesktopRuntimeRootfsFile $RootfsPath
        if ($verified.status -ne "pass") { return $verified }
    } else {
        $archive = Get-DesktopRuntimeRootfs -CacheDirectory $CacheDirectory -ProgressPath $ProgressPath
        if ($archive.status -ne "pass") { return $archive }
        $RootfsPath = $archive.path
        $verified = $archive.verification
        $downloaded = $archive.downloaded
    }
    if ($ProgressPath) { [IO.File]::WriteAllText($ProgressPath,"unpackingUbuntu") }
    $import=Invoke-DesktopUbuntuImport -Arguments @("--import",$configuration.distroId,$full,$RootfsPath,"--version","2") -CommandRunner $CommandRunner
    if($import.exit_code -ne 0){ return [pscustomobject]@{status="fail";failure_code="wsl_import_failed";detail=((@($import.stdout)+@($import.stderr))-join " ")} }
    if ($OnImported) { & $OnImported }
    $marker=New-DesktopRuntimeOwnershipMarker -RootfsSha256 $verified.sha256 -PackageRelease $PackageRelease -InstallationId $InstallationId -InstallationRoot $full
    $write=Write-DesktopRuntimeOwnershipMarker -Marker $marker -CommandRunner $CommandRunner
    if($write.exit_code -ne 0){ return [pscustomobject]@{status="fail";failure_code="wsl_ownership_marker_write_failed";detail="The distribution was imported but its ownership marker could not be verified"} }
    $readback=Get-DesktopRuntimeDistroStatus -CommandRunner $CommandRunner -SetupProbe:([bool]$ProgressPath)
    if(-not $readback.distro.ownership_marker_present -or -not (Test-DesktopRuntimeOwnershipMarkerJson $readback.distro.ownership_marker_json)){ return [pscustomobject]@{status="fail";failure_code="wsl_ownership_marker_readback_failed";detail="The distribution ownership marker did not pass read-back"} }
    return [pscustomobject]@{status="pass";detail="Imported and verified the owned WSL2 distribution";created=$true;downloaded=$downloaded;installation_id=$InstallationId}
}

. (Join-Path $script:DesktopRuntimeModuleRoot 'DesktopRuntimeDependencies.ps1')
. (Join-Path $script:DesktopRuntimeModuleRoot 'DesktopRuntimePackage.ps1')

# Presentation only. Never signal or terminate the shared WSLg host.
function Get-DesktopRuntimeBrandIcon {
    # The MSI ships Mira.ico only in its Icon table; the installed Start Menu
    # shortcut points at that cached copy.
    try {
        $product = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'product.json') -Raw | ConvertFrom-Json
        $name = "$($product.name) $($product.displayVersion)"
        $link = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\$name\$name.lnk"
        $location = (New-Object -ComObject WScript.Shell).CreateShortcut($link).IconLocation
        $path = ($location -replace ',-?\d+$', '').Trim('"')
        if ($path -and (Test-Path -LiteralPath $path -PathType Leaf)) { return $path }
    } catch {
        # The logo is optional.
    }
}

function Get-DesktopWslWindow {
    . (Join-Path $script:DesktopRuntimeModuleRoot 'windows-window-owner.ps1')
    Get-MiraWslWindow -ProductRoot $script:DesktopRuntimeModuleRoot -Distro (Get-DesktopRuntimeConfiguration).distroId
}

. (Join-Path $script:DesktopRuntimeModuleRoot 'DesktopRuntimeStorage.ps1')

Export-ModuleMember -Function `
    Get-DesktopRuntimeConfiguration, `
    Resolve-DesktopRuntimeOfflineRoot, `
    Get-DesktopRuntimeUiCopy, `
    Format-DesktopRuntimeUiCopy, `
    ConvertTo-DesktopRuntimeShellPayloadBase64, `
    ConvertTo-DesktopRuntimeBashSingleQuoted, `
    ConvertTo-DesktopRuntimeLinuxPath, `
    Get-WslFailureDetail, `
    Protect-DesktopRuntimeLogText, `
    ConvertTo-DesktopRuntimeArgumentString, `
    Invoke-DesktopRuntimeNativeCommand, `
    Invoke-DesktopRuntimeWslCommand, `
    Get-DesktopRuntimeDistroFromList, `
    Test-DesktopRuntimeOwnershipMarkerJson, `
    Get-DesktopRuntimeDistroStatus, `
    Test-DesktopRuntimeInstallLocation, `
    Invoke-DesktopRuntimePreflight, `
    Test-DesktopRuntimeRootfsFile, `
    Get-DesktopRuntimeRootfs, `
    Get-DesktopRuntimeInstallationRootHash, `
    New-DesktopRuntimeOwnershipMarker, `
    Write-DesktopRuntimeOwnershipMarker, `
    Import-DesktopRuntimeDistribution, `
    Install-DesktopRuntimePackage, `
    Test-DesktopShortcutRequested, `
    Get-DesktopRuntimeBrandIcon, Get-DesktopWslWindow

. (Join-Path $PSScriptRoot "DesktopRuntimeMaintenance.ps1")
Export-ModuleMember -Function Start-DesktopRuntimeMaintenance, Stop-DesktopRuntimeMaintenance, Get-RunningApplicationRuntime, Request-ApplicationExit, Stop-DesktopRuntimeForUpdate, Start-DesktopLaunchTrace, Receive-DesktopLaunchTrace

Export-ModuleMember -Function Get-DesktopRuntimeStorageRoot, Protect-DesktopRuntimePrivateDirectory, Protect-DesktopRuntimeStorage

Export-ModuleMember -Function Enter-DesktopRuntimeOperation, Exit-DesktopRuntimeOperation, Get-DesktopRuntimeStorageEntries
