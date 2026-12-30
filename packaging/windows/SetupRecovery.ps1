# Setup holds its user lock throughout. Only Windows sharing/lock violations
# can clear by waiting. Revalidate the entire root before any new attempt.
function Test-SetupFileBusy($Failure) {
    $cause = $Failure.Exception.GetBaseException()
    return ($cause -is [IO.IOException] -and ($cause.HResult -band 65535) -in 32,33)
}

function Initialize-SetupStorage {
    param([string]$InstallationRoot, [switch]$WithReports)
    foreach ($delay in 0,150,350,750,1500) {
        if ($delay) { Start-Sleep -Milliseconds $delay }
        try {
            try { $InstallationRoot = Get-DesktopRuntimeStorageRoot $InstallationRoot }
            catch {
                if ($_.Exception.Message -ne 'windows_setup_first_receipt_incomplete' -or
                    !(Restore-FirstSetupReceipt $InstallationRoot)) { throw }
                $InstallationRoot = Get-DesktopRuntimeStorageRoot $InstallationRoot
            }
            $current = Get-RecoveryProduct -Current
            $record = Start-RecoveryRecord
            if ($WithReports) { Initialize-DesktopReports $InstallationRoot }
            return @{ root=$InstallationRoot; product=$current; attempt=$record }
        } catch {
            if ($delay -eq 1500 -or !(Test-SetupFileBusy $_)) { throw }
        }
    }
}

# Only the MSI marks a first install as removable. Never infer that from a
# failed preflight or an absent installation.json (both also occur on repair).
function Get-RecoveryProduct {
    param([switch]$Current)
    $key = 'HKCU:\Software\LocalAIDesktopRuntime'
    $entry = Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
    if ($entry -and $entry.PSObject.Properties['CurrentProduct'] -and
        ($Current -or ($entry.PSObject.Properties['FreshSetupProduct'] -and $entry.CurrentProduct -eq $entry.FreshSetupProduct)) -and
        ($entry.CurrentProduct -as [string]) -match '^\{[A-Fa-f0-9-]{36}\}$' -and
        $entry.InstallLocation.TrimEnd('\') -eq $PSScriptRoot.TrimEnd('\')) {
        return $entry.CurrentProduct
    }
}

function Get-RecoveryPaths {
    $archive = (Get-DesktopRuntimeConfiguration).rootfs.file
    @('logs\windows-setup-stages.json','logs\windows-setup-stages.json.partial',
      'logs\windows-setup-report.json','logs\windows-prerequisite-report.json',
      'logs\windows-prerequisite-report.json.partial',
      'logs\windows-setup-report.json.partial','logs\windows-wsl-install-report.json.partial',
      'logs\windows-wsl-install-report.json','logs\windows-wsl-install-output.txt',
      "cache\$archive", "cache\$archive.partial",'installation.json',
      'logs','cache','edge-profile','web-browser','wsl')
}

function Start-RecoveryRecord {
    # After confirmed reset the existing MSI may need to resume prerequisites
    # in an empty root too. Its record must never grant uninstall rights.
    $productCode = Get-RecoveryProduct -Current
    $resumeOnly = $productCode -ne (Get-RecoveryProduct)
    if (-not $productCode) { return }
    [void](Get-DesktopRuntimeStorageRoot -InstallationRoot $InstallationRoot)
    $file = Join-Path $InstallationRoot 'setup-attempt.json'
    if (Test-Path -LiteralPath $file) {
        $prior = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
        if (!$resumeOnly -and !$prior.PSObject.Properties['resumeOnly'] -and $prior.product -eq $productCode -and
            !(Test-Path -LiteralPath (Join-Path $InstallationRoot 'installation.json'))) { return $prior }
        return
    }
    if ((Test-Path -LiteralPath (Join-Path $InstallationRoot 'setup-import.json')) -or (Test-Path -LiteralPath (Join-Path $InstallationRoot 'installation.json'))) { return }
    $existed = Test-Path -LiteralPath $InstallationRoot
    # Never mint fresh rollback authority over preexisting files, including
    # an interrupted update whose Windows installation record is absent.
    if ($existed -and [IO.Directory]::GetFileSystemEntries($InstallationRoot).Length) { return }
    $record = [ordered]@{ product=$productCode; id=[guid]::NewGuid().ToString('D')
        rootExisted=$existed; priorPaths=@() }
    if ($resumeOnly) { $record.resumeOnly = $true }
    [void][IO.Directory]::CreateDirectory($InstallationRoot)
    Write-SetupRecord $InstallationRoot $file $record
    if (!$resumeOnly) { return [pscustomobject]$record }
}

# The first write in legacy setup could be interrupted. Only recover an
# otherwise empty, MSI-confirmed install. Never grant rollback rights.
function Restore-FirstSetupReceipt {
    param([string]$InstallationRoot)
    if ($InstallationRoot -ne (Join-Path $PSScriptRoot 'runtime')) { return $false }
    $productCode = Get-RecoveryProduct -Current
    if (!$productCode) { return $false }
    $file = Join-Path $InstallationRoot 'setup-attempt.json'
    $items = @(Get-ChildItem -LiteralPath $InstallationRoot -Force -ErrorAction Stop)
    if ($items.Count -ne 1 -or $items[0].FullName -ne $file -or $items[0].PSIsContainer -or
        ($items[0].Attributes -band [IO.FileAttributes]::ReparsePoint) -or $items[0].Length -gt 1024) { return $false }
    $raw = [IO.File]::ReadAllText($file)
    if ($raw.Length -and $raw -notmatch ('^\s*\{\s*"product"\s*:\s*"' + [regex]::Escape($productCode) + '"')) { return $false }
    $record = [ordered]@{ product=$productCode; id=[guid]::NewGuid().ToString('D')
        rootExisted=$true; priorPaths=@(); resumeOnly=$true }
    $backup = Join-Path $PSScriptRoot ('interrupted-' + $record.id + '.bak')
    Write-SetupRecord $InstallationRoot $file $record $backup
    return $true
}

function Write-SetupRecord {
    param($InstallationRoot,$file,$record,[string]$Backup)
    # An ordinary write must not overwrite an existing receipt.
    # Keep staging outside the standard runtime so a power cut during the
    # first write cannot make that directory look like an unknown install.
    $stage = if ($InstallationRoot -eq (Join-Path $PSScriptRoot 'runtime')) { $PSScriptRoot } else { $InstallationRoot }
    $pending = Join-Path $stage ([IO.Path]::GetRandomFileName())
    $stream = [IO.File]::Open($pending,'CreateNew','Write','None')
    try {
        try {
            $bytes = [Text.Encoding]::UTF8.GetBytes(($record | ConvertTo-Json))
            $stream.Write($bytes,0,$bytes.Length)
            $stream.Flush($true)
        } finally { $stream.Dispose() }
        if ($Backup) { [IO.File]::Replace($pending,$file,$Backup) }
        else { [IO.File]::Move($pending,$file) }
    } catch {
        [IO.File]::Delete($pending)
        throw
    }
}

# Called only after successful package installation. A superseded receipt
# confers no rollback authority. Retire only records for the verified guest.
function Complete-SetupAttempt {
    param($Attempt)
    try {
        [void](Get-DesktopRuntimeStorageRoot $InstallationRoot)
        $receipt = Join-Path $InstallationRoot 'setup-attempt.json'
        $import = Join-Path $InstallationRoot 'setup-import.json'
        if (!(Test-Path -LiteralPath $receipt)) { return (!$Attempt -and !(Test-Path -LiteralPath $import)) }
        $prior = Get-Content -LiteralPath $receipt -Raw | ConvertFrom-Json
        $current = Get-RecoveryProduct -Current
        if (!$current) { return $false }
        if ($Attempt -and ($prior.id -ne $Attempt.id -or $prior.product -ne $Attempt.product -or
            $prior.product -ne $current)) { return $false }
        $state = Get-Content -LiteralPath (Join-Path $InstallationRoot 'installation.json') -Raw | ConvertFrom-Json
        $guest = (Get-DesktopRuntimeDistroStatus -SetupProbe).distro
        if (!$guest.present -or !(Test-DesktopRuntimeOwnershipMarkerJson $guest.ownership_marker_json)) { return $false }
        $marker = $guest.ownership_marker_json | ConvertFrom-Json
        $path = Join-Path $InstallationRoot 'wsl'
        if ($marker.installation_id -ne $state.installation_id -or
            $marker.installation_root_hash -ne (Get-DesktopRuntimeInstallationRootHash $path)) { return $false }
        if (Test-Path -LiteralPath $import) {
            $owned = Get-Content -LiteralPath $import -Raw | ConvertFrom-Json
            $reg = Get-RecoveryRegistration $state.distro_id
            if (!$reg -or $owned.attempt -ne $prior.id -or $prior.id -ne $state.installation_id -or
                $reg.PSChildName -ne $owned.registration -or
                (([string]$reg.BasePath -replace '^\\\\\?\\','').TrimEnd('\') -ne $path)) { return $false }
            [IO.File]::Delete($import)
        }
        [IO.File]::Delete($receipt)
        return $true
    } catch { return $false }
}

function Get-RecoveryRegistration {
    param($Name)
    $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss'
    if (Test-Path -LiteralPath $key) {
        foreach ($child in Get-ChildItem -LiteralPath $key -ErrorAction Stop) {
            $item = Get-ItemProperty -LiteralPath $child.PSPath
            if ($item.DistributionName -eq $Name) { return $item }
        }
    }
}

function Remove-IncompleteSetup {
    param($Record)
    $ErrorActionPreference = 'Stop'
    $receipt = Join-Path $InstallationRoot 'setup-attempt.json'
    if (-not $Record -or $Record.PSObject.Properties['resumeOnly'] -or $Record.product -ne (Get-RecoveryProduct) -or
        (Get-Content -LiteralPath $receipt -Raw | ConvertFrom-Json).id -ne $Record.id) {
        throw 'This installation is no longer eligible for removal.'
    }
    [void](Get-DesktopRuntimeStorageRoot $InstallationRoot)
    if (Test-Path -LiteralPath (Join-Path $InstallationRoot 'installation.json')) {
        throw 'This installation is no longer eligible for removal.'
    }
    $allowed = @(Get-RecoveryPaths)
    # Refuse redirected paths before touching their contents.
    foreach ($rel in @('') + $allowed) {
        $path = if ($rel) { Join-Path $InstallationRoot $rel } else { $InstallationRoot }
        if ((Test-Path -LiteralPath $path) -and ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Setup found a redirected path. Its contents have been left untouched.'
        }
    }
    $ownedFile = Join-Path $InstallationRoot 'setup-import.json'
    $config = Get-DesktopRuntimeConfiguration
    if (Test-Path -LiteralPath $ownedFile) {
        $owned = Get-Content -LiteralPath $ownedFile -Raw | ConvertFrom-Json
        $reg = Get-RecoveryRegistration $config.distroId
        if ($owned.attempt -ne $Record.id) { throw 'The runtime ownership record does not match this attempt.' }
        if ($reg) {
            $base = [string]$reg.BasePath -replace '^\\\\\?\\',''
            if ($reg.PSChildName -ne $owned.registration -or $base.TrimEnd('\') -ne (Join-Path $InstallationRoot 'wsl')) {
                throw 'The registered distribution has changed. It has not been removed.'
            }
            $removed = Invoke-DesktopRuntimeWslCommand -Arguments @('--unregister',$config.distroId)
            if ($removed.exit_code -ne 0 -or (Get-RecoveryRegistration $config.distroId)) {
                throw 'Windows did not remove the distribution created by this attempt.'
            }
        }
        [IO.File]::Delete($ownedFile)
    }
    # Windows Installer removes its own components and shortcuts. No blanket
    # removal of AppData, Downloads, WSL features or other distributions.
    $msi = Invoke-DesktopRuntimeNativeCommand -FilePath 'msiexec.exe' -Arguments @('/x',$Record.product,'/quiet','/norestart')
    if ($msi.exit_code -notin @(0,3010)) { throw "Windows Installer could not remove HACCU Desktop (error $($msi.exit_code))." }
    Clear-DesktopRuntimeResume
    foreach ($rel in $allowed) {
        if ($rel -in $Record.priorPaths) { continue }
        $path = Join-Path $InstallationRoot $rel
        if ($rel -in @('logs','cache','edge-profile','web-browser','wsl')) {
            if ([IO.Directory]::Exists($path) -and ![IO.Directory]::GetFileSystemEntries($path).Length) { [IO.Directory]::Delete($path) }
        } elseif ([IO.File]::Exists($path)) {
            [IO.File]::Delete($path)
        }
    }
    [IO.File]::Delete($receipt)
    if (!$Record.rootExisted -and ![IO.Directory]::GetFileSystemEntries($InstallationRoot).Length) { [IO.Directory]::Delete($InstallationRoot) }
    if ([IO.Directory]::Exists($PSScriptRoot) -and ![IO.Directory]::GetFileSystemEntries($PSScriptRoot).Length) { [IO.Directory]::Delete($PSScriptRoot) }
}

# WinForms callbacks have child scopes. Share ownership with the finalizer,
# but never keep the operation locked merely to display a handoff result.
function Release-SetupLock {
    if ($null -ne $setupLock.held) {
        Exit-DesktopRuntimeOperation $setupLock.held
        $setupLock.held = $null
    }
}

# Require a matching terminal report. Never display or reuse an old worker's
# outcome. Record only the rejection category, not untrusted report contents.
function Read-SetupWorkerReport($Path, $Worker, $Expected, $Timeline) {
    $reason = 'missing'
    try {
        if ([IO.File]::Exists($Path)) {
            $reason = 'unreadable'
            $report = Get-Content -LiteralPath $Path -Encoding UTF8 -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
            $reason = 'worker_mismatch'
            if ($report -and $report.PSObject.Properties['worker_id'] -and
                $report.worker_id -is [string] -and $report.worker_id -eq $Worker) {
                $reason = 'exit_mismatch'
                if ($Expected -and $report.PSObject.Properties['status'] -and
                    $report.status -is [string] -and $report.status -eq $Expected) { return $report }
            }
        }
    } catch { $reason = 'unreadable' }
    $Timeline['report_rejection'] = $reason
}

# Each retry owns a fresh progress channel and timeline, even after a killed worker.
function Start-SetupWorker {
    $id = [guid]::NewGuid().ToString('N')
    $startInfo.EnvironmentVariables['HACCU_SETUP_WORKER_ID'] = $id
    $script:progressReport = [ordered]@{ worker_id=$id; status='in_progress' }
    if ($progressPath) { Remove-Item -LiteralPath $progressPath -ErrorAction SilentlyContinue }
    $script:progressPath = [IO.Path]::GetTempFileName()
    $startInfo.Arguments = ConvertTo-DesktopRuntimeArgumentString ($arguments + @("-ProgressPath", $progressPath))
    $stageState.stage = $stageState.operation = ""
    $stageState.bytes = -1
    $stageState.report = $progressReport
    Write-DesktopCheckpoint $progressReport $stageLog 'start_worker'
    [void]$process.Start()
    $timer.Start()
}

# MSI owns both the shortcut and the user's choice. Update Explorer's view
# after installation, without writing another link or changing desktop settings.
function Update-SetupShortcut {
    try {
        $wanted = Test-DesktopShortcutRequested
        if ($wanted -ne 1) { return 'not_requested' }
        $desktop = [Environment]::GetFolderPath('Desktop')
        if (!$desktop) { return 'unavailable' }
        $link = Join-Path $desktop "$displayName.lnk"
        if (![IO.File]::Exists($link)) { return 'missing' }
        if (!('HaccuSetupShell' -as [type])) {
            Add-Type -Name HaccuSetupShell -Namespace '' -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("shell32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode, ExactSpelling=true)]
public static extern void SHChangeNotify(int change, uint flags, string item, System.IntPtr unused);
'@
        }
        # SHCNE_UPDATEITEM, SHCNF_PATHW | SHCNF_FLUSHNOWAIT
        [HaccuSetupShell]::SHChangeNotify(0x2000, 0x3005, $link, [IntPtr]::Zero)
        return 'notified'
    } catch { return 'unavailable' }
}

# The launcher stops watching after 30 seconds. Setup still owns its
# bounded wait. A missing receipt must not hide a late, uniquely owned window.
function Test-SetupWindow($Receipt, $Launcher) {
    if (!$Receipt) { return $false }
    $late = $Receipt -ceq 'unobserved'
    if ($late -and $Launcher.HasExited) { return $false }
    $windowProcessId = 0
    if (!$late -and (![int]::TryParse($Receipt, [ref]$windowProcessId) -or $windowProcessId -le 0)) { return $false }
    try {
        $window = Get-DesktopWslWindow
        return ($null -ne $window -and $window.MainWindowHandle -ne [IntPtr]::Zero -and
            ($late -or $window.Id -eq $windowProcessId))
    } catch { return $false }
}

function Save-SetupHandoff([string]$Stage) {
    # Normal launches replace the launch report, not the setup timeline.
    try {
        $progressReport['handoff'] = $Stage
        if ($handoff.process -and $handoff.process.HasExited) {
            $progressReport['launch_exit'] = $handoff.process.ExitCode
        } else { $progressReport.Remove('launch_exit') }
        Write-DesktopCheckpoint $progressReport $stageLog $Stage -Final
    } catch { Write-Verbose 'Handoff checkpoint unavailable' }
}

function Set-DesktopRuntimeResume {
    $launcher = Join-Path $PSScriptRoot "HACCU.exe"
    $resumeArguments = @("/resume")
    if ($OfflineRoot -or $InstallationRoot -ne (Join-Path $PSScriptRoot "runtime")) { $resumeArguments += $InstallationRoot }
    if ($OfflineRoot) { $resumeArguments += $OfflineRoot }
    $command = '"' + $launcher + '" ' + (ConvertTo-DesktopRuntimeArgumentString $resumeArguments)
    # RunOnce commands over 260 characters are ignored by Windows; setup resumes from the app shortcut instead.
    if ($command.Length -gt 260) { Clear-DesktopRuntimeResume; return $false }
    $runOnce = "HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce"
    if (-not (Test-Path -LiteralPath $runOnce)) { New-Item -Path $runOnce -Force | Out-Null }
    New-ItemProperty -Path $runOnce -Name "LocalAIDesktopRuntimeSetup" -Value $command -PropertyType String -Force | Out-Null
    try {
        $user = [Security.Principal.WindowsIdentity]::GetCurrent()
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user.Name
        $trigger.EndBoundary = (Get-Date).AddDays(2).ToString('s')
        $principal = New-ScheduledTaskPrincipal -UserId $user.User.Value -LogonType Interactive -RunLevel Limited
        $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -DeleteExpiredTaskAfter (New-TimeSpan -Minutes 1)
        $action = New-ScheduledTaskAction -Execute $launcher -Argument (ConvertTo-DesktopRuntimeArgumentString ($resumeArguments + '/early'))
        Register-ScheduledTask -TaskName $resumeTask -Action $action -Principal $principal -Trigger $trigger -Settings $settings -Force | Out-Null
    } catch { } # Managed desktops may deny tasks. RunOnce remains armed.
    return $true
}

function Clear-DesktopRuntimeResume {
    try { Unregister-ScheduledTask -TaskName $resumeTask -Confirm:$false -ErrorAction SilentlyContinue } catch { }
    Remove-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce" -Name "LocalAIDesktopRuntimeSetup" -ErrorAction SilentlyContinue
}
