# Mechanical stdio transport for the existing Linux AppProcess incarnation lease.
# Dot-sourced by DesktopWslRuntime; never creates a second lock or registry.
function Start-DesktopRuntimeMaintenance {
    param([Parameter(Mandatory = $true)][string]$ProgramRoot, [string]$User = 'root')
    $c=Get-DesktopRuntimeConfiguration
    $info=[Diagnostics.ProcessStartInfo]::new(); $info.FileName='wsl.exe'
    $info.Arguments=ConvertTo-DesktopRuntimeArgumentString @('-d',$c.distroId,'-u',$User,'--',"$ProgramRoot/node/bin/node","$ProgramRoot/src/shims/desktop-maintenance.mjs",$c.dataRoot,$ProgramRoot)
    $info.UseShellExecute=$false; $info.CreateNoWindow=$true
    $info.RedirectStandardInput=$true; $info.RedirectStandardOutput=$true; $info.RedirectStandardError=$true
    $process=[Diagnostics.Process]::new(); $process.StartInfo=$info; [void]$process.Start()
    $held=[pscustomobject]@{process=$process;stderr=$process.StandardError.ReadToEndAsync();stdout=$null;ready=$false;settled=$false;error='windows_maintenance_admission_timeout: Application admission did not settle'}
    try {
        $line=$process.StandardOutput.ReadLineAsync()
        if ($line.Wait(10000)) {
            $held.stdout=$process.StandardOutput.ReadToEndAsync()
            $held.ready=$line.Result -eq 'MIRA_MAINTENANCE_READY'
            if (-not $held.ready -and $process.WaitForExit(10000)) {
                $held.error='windows_application_not_stopped: '+(Protect-DesktopRuntimeLogText $held.stderr.Result.Trim())
            }
        }
    } catch { $held.error='windows_maintenance_admission_failed: '+$_.Exception.Message }
    return $held
}

function Stop-DesktopRuntimeMaintenance {
    param([Parameter(Mandatory = $true)][object]$Held, [switch]$DistributionRemoved)
    if (-not $Held.process.HasExited) { $Held.process.StandardInput.Close() }
    if (-not $Held.process.WaitForExit(10000)) { throw 'windows_maintenance_stop_failed: Application admission remains held' }
    $detail=$Held.stderr.Result
    if ($null -ne $Held.stdout) { [void]$Held.stdout.Result }
    $code=$Held.process.ExitCode; $Held.settled=$true
    $Held.process.Dispose()
    if ($Held.ready -and -not $DistributionRemoved -and $code -ne 0) { throw ('windows_maintenance_stop_failed: '+(Protect-DesktopRuntimeLogText $detail.Trim())) }
}

# A minimized MIRA window is still open. Windows services and unrelated Edge
# profiles do not count as the application window.
function Test-DesktopRuntimeWindowPresent {
    param([string]$Profile)
    if (Get-DesktopWslWindow) { return $true }
    # Upgrades may still have an older Edge-based window.
    $session = (Get-Process -Id $PID).SessionId
    $pattern = '--user-data-dir="?'+[regex]::Escape($Profile)+'(?:"|\s|$)'
    foreach ($browser in @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" -ErrorAction Stop)) {
        if ($browser.CommandLine -and ($browser.CommandLine -notmatch $pattern -or $browser.CommandLine -match '(?:^|\s)--type=')) { continue }
        if ($browser.SessionId -ne $session) {
            if ($browser.CommandLine -match $pattern) { return $true }
            continue
        }
        $process = Get-Process -Id $browser.ProcessId -ErrorAction SilentlyContinue
        if ($process -and $process.MainWindowHandle -ne [IntPtr]::Zero) { return $true }
    }
    return $false
}

function Test-ApplicationLoopbackUrl {
    param([string]$Url)
    return -not [string]::IsNullOrWhiteSpace($Url) -and $Url -match '^http://(?:127\.0\.0\.1|localhost):\d+/?$'
}

function Request-ApplicationExit {
    param([string]$Url, [string]$IncarnationId)
    if (-not (Test-ApplicationLoopbackUrl $Url) -or [string]::IsNullOrWhiteSpace($IncarnationId)) { return }
    try {
        $endpoint = ([uri]$Url).GetLeftPart([UriPartial]::Authority) + "/_runtime/exit"
        Invoke-WebRequest -Uri $endpoint -Method Post -Headers @{ "x-ui-action"="exit"; "x-mira-incarnation"=$IncarnationId } -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 2 | Out-Null
    } catch {}
}

function Read-ApplicationResponseText {
    param([Parameter(Mandatory = $true)][object]$Response)
    # Windows PowerShell5.1 returns byte[] when a loopback response omits a
    # text Content-Type. Decode at this transport boundary, not in the app.
    if ($Response.Content -is [byte[]]) { return [Text.Encoding]::UTF8.GetString($Response.Content) }
    return $Response.Content -as [string]
}

function Get-RunningApplicationRuntime {
    param([switch]$IncludeBlocked, [switch]$SetupProbe)
    $configuration = Get-DesktopRuntimeConfiguration
    $runtimeCommand = "test -f '$($configuration.dataRoot)/runtime.json' && cat '$($configuration.dataRoot)/runtime.json'"
    $readback = Invoke-DesktopRuntimeWslCommand -SetupProbe:$SetupProbe -Arguments @("-d",$configuration.distroId,"-u",$configuration.runtimeUser,"--","sh","-lc",$runtimeCommand)
    if ($readback.exit_code -ne 0) { return $null }
    try {
        $candidate = (($readback.stdout | ForEach-Object { $_ -as [string] }) -join "`n") | ConvertFrom-Json
        $pidValue = [int]$candidate.pid
        if ($pidValue -le 0 -or -not (Test-ApplicationLoopbackUrl ($candidate.publicUrl -as [string])) -or -not (Test-ApplicationLoopbackUrl ($candidate.progressUrl -as [string]))) { return $null }
        $processCommand = "test -r /proc/$pidValue/cmdline && tr '\000' ' ' < /proc/$pidValue/cmdline | grep -Fq -- '$($configuration.packageRoot)/src/launcher.mjs'"
        $processProbe = Invoke-DesktopRuntimeWslCommand -SetupProbe:$SetupProbe -Arguments @("-d",$configuration.distroId,"-u",$configuration.runtimeUser,"--","sh","-lc",$processCommand)
        if ($processProbe.exit_code -ne 0) { return $null }

        try {
            $healthUrl = ([uri]$candidate.publicUrl).GetLeftPart([UriPartial]::Authority) + "/_runtime/health"
            try {
                $response = Invoke-WebRequest -Uri $healthUrl -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 2
            } catch [Net.WebException] {
                # PS5.1 reports a live but blocked runtime as HTTP 503.
                if (!$IncludeBlocked -or !$SetupProbe -or !$_.Exception.Response -or [int]$_.Exception.Response.StatusCode -ne 503) { return $null }
                $response = @{StatusCode=503; Content=$_.ErrorDetails.Message}
            }
            $health = (Read-ApplicationResponseText $response) | ConvertFrom-Json
            $ready = $response.StatusCode -eq 200 -and $health.status -eq "ok"
            $blocked = $IncludeBlocked -and $response.StatusCode -in 200,503 -and $health.status -eq "blocked"
            if (($ready -or $blocked) -and -not [string]::IsNullOrWhiteSpace(($candidate.incarnationId -as [string])) -and ($health.incarnationId -as [string]) -ceq ($candidate.incarnationId -as [string]) -and -not [string]::IsNullOrWhiteSpace(($health.uiAssetRevision -as [string]))) {
                return [pscustomobject]@{ runtime=$candidate; url=($candidate.publicUrl -as [string]); phase="ready" }
            }
        } catch {}

    } catch {}
    return $null
}

# The launcher owns its session-local mutex until the guest and Edge have
# settled. OpenExisting handles must not themselves keep that mutex alive.
function Test-DesktopLauncherPresent {
    param([string]$Name)
    [Threading.Mutex]$handle = $null
    if (![Threading.Mutex]::TryOpenExisting($Name, [ref]$handle)) { return $false }
    $handle.Dispose()
    return $true
}

function Request-DesktopRuntimeUpdateExit {
    param([Parameter(Mandatory = $true)][string]$InstallationRoot)
    $name = "Local\MiraLaunch-" + (Get-DesktopRuntimeInstallationRootHash $InstallationRoot)
    if (!(Test-DesktopLauncherPresent $name)) { return }
    $state = Get-Content -LiteralPath (Join-Path $InstallationRoot 'installation.json') -Raw | ConvertFrom-Json
    $distro = (Get-DesktopRuntimeDistroStatus -SetupProbe).distro
    if (!$distro.present -or !(Test-DesktopRuntimeOwnershipMarkerJson $distro.ownership_marker_json)) {
        throw 'wsl_distro_not_owned: HACCU Desktop'
    }
    $marker = $distro.ownership_marker_json | ConvertFrom-Json
    if ($marker.installation_root_hash -ne (Get-DesktopRuntimeInstallationRootHash (Join-Path $InstallationRoot 'wsl')) -or
        $marker.installation_id -ne $state.installation_id) { throw 'wsl_distro_installation_mismatch: HACCU Desktop' }

    try { $running = Get-RunningApplicationRuntime -SetupProbe -IncludeBlocked }
    catch {
        if ($_.Exception.Message -notlike 'wsl_probe_timeout:*') { throw }
        throw 'windows_application_running: HACCU Desktop'
    }
    if ($running) {
        Request-ApplicationExit $running.url $running.runtime.incarnationId
        $timer = [Diagnostics.Stopwatch]::StartNew()
        while ((Test-DesktopLauncherPresent $name) -and $timer.Elapsed.TotalSeconds -lt 30) {
            Start-Sleep -Milliseconds 250
        }
    }
    if (Test-DesktopLauncherPresent $name) { throw 'windows_application_running: HACCU Desktop' }
}

function Stop-DesktopRuntimeForUpdate {
    param([Parameter(Mandatory = $true)][string]$InstallationRoot, [switch]$Interactive)
    while ($true) {
        try { Request-DesktopRuntimeUpdateExit $InstallationRoot; return }
        catch {
            if (!$Interactive -or $_.Exception.Message -notlike 'windows_application_running:*') { throw }
            $popup = New-Object -ComObject WScript.Shell
            if ($popup.Popup((Format-DesktopRuntimeUiCopy 'windowsSetup.closeApplication'), 0, 'HACCU Desktop', 4149) -ne 4) { throw }
        }
    }
}

# Drain continuously, including after the window opens. Keep only the first
# structured failure, never the vendor's stderr, command line or user paths.
function Start-DesktopLaunchTrace([Diagnostics.Process]$Process) {
    $worker = [PowerShell]::Create()
    $state = [hashtable]::Synchronized(@{ stop=$false; failure=$null; closing=$false })
    try {
        [void]$worker.AddScript({
            param($reader,$state)
            $buffer = [char[]]::new(2048)
            $line = ''
            $discard = $false
            while (!$state.stop) {
                $read = $reader.ReadAsync($buffer,0,$buffer.Length)
                while (!$read.Wait(200)) { if ($state.stop) { return } }
                if (!$read.Result) { break }
                foreach ($part in ([string]::new($buffer,0,$read.Result) -split '(?<=\n)')) {
                    if (!$discard) { $line += $part }
                    if ($line.Length -gt 600) { $discard = $true; $line = '' }
                    if (!$part.EndsWith("`n")) { continue }
                    if (!$discard -and $line -cmatch '^HACCU_CLOSING\r?\n\z') { $state.closing = $true }
                    if (!$state.failure -and !$discard -and $line -cmatch '^HACCU_LAUNCH ([a-z-]{2,24})((?: (?:MIRA_|PI_|LOCAL_MODEL_|APP_SHELL_|LLAMA_|PHASE[0-9]_|E)[A-Z_0-9]{1,80}){1,6})\r?\n\z') {
                        $state.failure = @{stage=$Matches[1]; codes=$Matches[2].Trim().Split(' ')}
                    }
                    $line = ''
                    $discard = $false
                }
            }
        }).AddArgument($Process.StandardError).AddArgument($state)
        return @{ worker=$worker; state=$state; task=$worker.BeginInvoke() }
    } catch {
        $worker.Dispose()
        # A diagnostic failure must not block a live launcher on a full pipe.
        [void]$Process.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null)
    }
}

function Receive-DesktopLaunchTrace($Trace) {
    if (!$Trace) { return }
    try {
        if (!$Trace.task.AsyncWaitHandle.WaitOne(1000)) { $Trace.state.stop = $true }
        return $Trace.state.failure
    } finally { $Trace.worker.Dispose() }
}
