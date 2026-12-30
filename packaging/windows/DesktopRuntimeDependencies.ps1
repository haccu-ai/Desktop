# Windows supplies transport only. No executable, destination, host or option
# comes from a mirror; the guest's APT/keyring selects and authenticates files.
function Receive-DesktopUbuntuFiles {
    param([string]$Directory, [string[]]$Paths, [string]$ProgressPath, [string]$LogPath, [switch]$Alternate)
    if (!$Paths.Count -or $Paths.Count -gt 512) { throw 'windows_dependency_plan_invalid' }
    $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
    $config = Join-Path $Directory 'requests'
    $mirror = if ($Alternate) { 'https://mirrors.edge.kernel.org/ubuntu' } else { 'https://archive.ubuntu.com/ubuntu' }
    $requests = for ($i=0; $i -lt $Paths.Count; $i++) {
        $item = $Paths[$i]
        if ($item -cnotmatch '^(dists/noble(-updates|-security)?/(InRelease|(main|universe)/binary-amd64/Packages\.xz)|pool/(main|universe)/[a-z0-9+.-]+/[a-z0-9+.-]+/[A-Za-z0-9.+_~-]+\.deb)$' -or $item -match '/\.\.?/') {
            throw 'windows_dependency_plan_invalid'
        }
        "url = $mirror/$item"
        "output = $i"
    }
    [IO.File]::WriteAllLines($config,[string[]]$requests,[Text.Encoding]::ASCII)
    $info = [Diagnostics.ProcessStartInfo]::new()
    $info.FileName = $curl
    $info.WorkingDirectory = $Directory
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardError = $true
    $info.Arguments = '-q --silent --show-error --fail --fail-early --proto =https --connect-timeout 12 --max-time 75 --max-filesize 100000000 --retry 1 --parallel --parallel-max 5 --config requests'
    $process = [Diagnostics.Process]::Start($info)
    try {
        $read = $process.StandardError.ReadToEndAsync()
        $timer = [Diagnostics.Stopwatch]::StartNew()
        do {
            $bytes = 0L
            foreach ($file in [IO.DirectoryInfo]::new($Directory).GetFiles()) {
                if ($file.Name -match '^[0-9]+$') { $bytes += $file.Length }
            }
            if ($ProgressPath) { [IO.File]::WriteAllText($ProgressPath,"downloadingComponents|$bytes|") }
            if ($timer.Elapsed.TotalSeconds -gt 300 -or $bytes -gt 1073741824) { throw 'windows_dependency_download_failed' }
        } until ($process.WaitForExit(500))
        if ($process.ExitCode -ne 0) {
            $detail = Protect-DesktopRuntimeLogText ($read.GetAwaiter().GetResult())
            [IO.File]::AppendAllText($LogPath,"curl exit $($process.ExitCode): $detail`n")
            throw 'windows_dependency_download_failed'
        }
    } finally {
        try { if (!$process.HasExited) { $process.Kill(); $process.WaitForExit() } } finally { $process.Dispose() }
    }
}

function Initialize-DesktopUbuntuDependencies {
    param([string]$Stage, [string]$Distro, [string]$ProgressPath, [string]$LogPath, [scriptblock]$CommandRunner)
    $indexes = foreach ($suite in 'noble','noble-updates','noble-security') {
        foreach ($index in 'InRelease','main/binary-amd64/Packages.xz','universe/binary-amd64/Packages.xz') {
            "dists/$suite/$index"
        }
    }
    $directory = Get-DesktopUbuntuInbox $Stage
    for ($attempt=1; $attempt -le 2; $attempt++) {
        [void](New-Item -ItemType Directory -Path $directory -ErrorAction Stop)
        try {
            Protect-DesktopRuntimePrivateDirectory $directory
            [IO.File]::WriteAllText((Join-Path $directory 'owner'), $Stage)
            $inbox = ConvertTo-DesktopRuntimeLinuxPath $directory
            $paths = $indexes
            foreach ($step in 'plan','verify') {
                [IO.File]::AppendAllText($LogPath,"::ubuntu $attempt $step ($($paths.Count) files)`n")
                Receive-DesktopUbuntuFiles $directory $paths $ProgressPath $LogPath -Alternate:($attempt -eq 2)
                if ($ProgressPath) { [IO.File]::WriteAllText($ProgressPath,'verifyingPackage') }
                $argsList = @('-d',$Distro,'-u','root','--','bash',"$Stage/dependencies.sh",$step,$inbox)
                $run = Invoke-DesktopRuntimeWslCommand -Arguments $argsList -CommandRunner $CommandRunner
                if ($run.exit_code -ne 0) {
                    [IO.File]::AppendAllText($LogPath,((@($run.stderr)+@($run.stdout)) -join "`n") + "`n")
                    throw 'windows_dependency_verification_failed'
                }
                if ($step -eq 'plan') {
                    for ($i=0; $i -lt $indexes.Count; $i++) { [IO.File]::Delete((Join-Path $directory "$i")) }
                    $paths = @($run.stdout | Where-Object { $_ -clike 'ubuntu:*' } | ForEach-Object { $_.Substring(7) })
                }
            }
            return
        } catch {
            # A mirror can rotate between the signed index and pool requests.
            if ($attempt -eq 2 -or $_.Exception.Message -notin 'windows_dependency_verification_failed','windows_dependency_download_failed') { throw }
            Start-Sleep -Seconds 2
        } finally {
            Remove-DesktopUbuntuInbox $Stage
        }
    }
}

function Get-DesktopUbuntuInbox([ValidatePattern('^/(?:var/)?tmp/mira-package[.][a-zA-Z0-9]{8}$')][string]$Stage) {
    Join-Path ([IO.Path]::GetTempPath()) ('HACCU-Ubuntu-' + $Stage.Substring($Stage.Length - 8))
}

# Called under the per-user Install mutex. A previous curl may outlive
# PowerShell: Windows cannot move its active working directory.
function Remove-DesktopUbuntuInbox([string]$Stage) {
    $dir = [IO.DirectoryInfo]::new((Get-DesktopUbuntuInbox $Stage))
    if (!$dir.Exists) { return }
    if ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'windows_runtime_storage_unsafe' }
    $owner = Join-Path $dir.FullName 'owner'
    if (![IO.File]::Exists($owner) -or [IO.File]::ReadAllText($owner) -cne $Stage) { throw 'windows_runtime_storage_unsafe' }
    foreach ($entry in $dir.GetFileSystemInfos()) {
        if ($entry.Attributes -band ([IO.FileAttributes]::ReparsePoint -bor [IO.FileAttributes]::Directory) -or
            $entry.Name -cnotmatch '^(owner|requests|[0-9]{1,3})$') { throw 'windows_runtime_storage_unsafe' }
    }
    $destination = $dir.FullName + '-' + [guid]::NewGuid().ToString('N')
    for ($wait=0; ; $wait++) {
        try { $dir.MoveTo($destination); break }
        catch [IO.IOException] {
            if ($wait -ge 75) { throw }
            Start-Sleep -Seconds 1
        }
    }
    foreach ($file in $dir.GetFiles()) { $file.Delete() }
    $dir.Delete()
}

# WSL's LxssUserSession::_LaunchOOBEIfNeeded runs synchronously on first
# registration. Scope its per-user welcome flag to this import, not later use.
function Invoke-DesktopUbuntuImport {
    param([string[]]$Arguments, [scriptblock]$CommandRunner)
    if ($CommandRunner) { return Invoke-DesktopRuntimeWslCommand -Arguments $Arguments -CommandRunner $CommandRunner }
    $key = Open-DesktopWelcomeKey -Create
    try { Invoke-DesktopFirstDistributionImport $key $Arguments }
    finally { if ($key) { $key.Dispose() } }
}

function Invoke-DesktopFirstDistributionImport {
    param($Key, [string[]]$Arguments)
    # Recognisable non-zero DWORDs let the next guarded install restore an
    # interrupted override, including when the distro is already registered.
    $changed = $false
    $name = 'OOBEComplete'
    try {
        if ($Key) { Restore-DesktopWelcome $Key }
        if ($Key -and !$Key.SubKeyCount) {
            $prior = $Key.GetValue($name)
            if ($null -eq $prior -or ($prior -is [int] -and $prior -eq 0)) {
                $marker = if ($null -eq $prior) { 0x48414330 } else { 0x48414331 }
                $Key.SetValue($name, $marker, [Microsoft.Win32.RegistryValueKind]::DWord)
                $changed = $true
            }
        }
    } catch { Write-Verbose 'WSL controls its welcome window' }
    try { Invoke-DesktopRuntimeWslCommand -Arguments $Arguments }
    finally {
        if ($changed) { Restore-DesktopWelcome $Key }
    }
}

function Restore-DesktopWelcome($Key) {
    try {
        $name = 'OOBEComplete'
        $v = $Key.GetValue($name)
        if ($v -isnot [int]) { return }
        if ($v -eq 0x48414330) { $Key.DeleteValue($name, $false) }
        if ($v -eq 0x48414331) { $Key.SetValue($name, 0, [Microsoft.Win32.RegistryValueKind]::DWord) }
    } catch { Write-Verbose 'WSL welcome preference unavailable' }
}

function Open-DesktopWelcomeKey([switch]$Create) {
    $path = 'Software\Microsoft\Windows\CurrentVersion\Lxss'
    try {
        if ($Create) { return [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($path) }
        return [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($path,$true)
    } catch { Write-Verbose 'WSL welcome preference unavailable' }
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
