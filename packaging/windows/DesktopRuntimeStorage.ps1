# S-DIST native storage mechanics. Callers retain installation/WSL ownership.
function Get-DesktopRuntimeStorageRoot {
    param([Parameter(Mandatory = $true)][string]$InstallationRoot)
    $full = [IO.Path]::GetFullPath($InstallationRoot).TrimEnd('\')
    $drive = [IO.Path]::GetPathRoot($full).TrimEnd('\')
    if ($full -eq $drive -or $full.StartsWith('\\')) { throw 'windows_runtime_storage_unsafe: Choose a private local folder, not a drive root' }
    # A plain runtime folder below a redirected parent is not a local claim.
    for ($parent = [IO.Directory]::GetParent($full); $parent; $parent = $parent.Parent) {
        if ($parent.Exists -and ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'windows_runtime_storage_unsafe' }
    }
    if (Test-Path -LiteralPath $full) {
        $item = Get-Item -LiteralPath $full -Force
        if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'windows_runtime_storage_unsafe: The runtime folder must not be a link' }
        [void](Get-DesktopRuntimeStorageEntries $full)
    }
    return $full
}

# Only dedicated browser profiles contain dynamically named descendants.
# Walk one level at a time so a junction is never traversed during cleanup.
function Get-PrivateProfileContents {
    param([IO.DirectoryInfo]$Directory)
    foreach ($child in $Directory.EnumerateFileSystemInfos()) {
        if ($child.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'windows_runtime_storage_unsafe' }
        if ($child -is [IO.DirectoryInfo]) { Get-PrivateProfileContents $child }
        $child
    }
}

# A valid installation record never grants ownership of arbitrary siblings.
# Keep the validation and selective cleanup lists together.
function Get-DesktopRuntimeStorageEntries {
    param([string]$Root, [switch]$ForRemoval)
    $config = Get-DesktopRuntimeConfiguration
    $archive = $config.rootfs.file
    $contents = @{
        logs = @('windows-setup-stages.json','windows-setup-report.json','windows-prerequisite-report.json','windows-wsl-install-report.json',
                 'windows-wsl-install-output.txt','windows-wsl-launch.json')
        cache = @($archive,"$archive.partial")
        wsl = @('ext4.vhdx','shortcut.ico') # WSL Start menu icon
    }
    $contents.logs += @($contents.logs | Where-Object { $_ -like '*.json' } | ForEach-Object { "$_.partial" })
    $profiles = @('web-browser','edge-profile')
    $records = @('installation.json','repair.pending','setup-attempt.json','setup-import.json')
    $entries = @(Get-ChildItem -LiteralPath $Root -Force -ErrorAction Stop)
    if (!$entries.Count) { return }
    $unsafe = 'windows_runtime_storage_unsafe'
    foreach ($entry in $entries) {
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw $unsafe }
        if (!$entry.PSIsContainer) {
            if ($entry.Name -notin $records) { throw $unsafe }
            continue
        }
        if ($entry.Name -eq 'share-cache') {
            # namedAttachment creates one mkdtemp directory per document. An
            # interrupted copy can leave the directory empty. Never recurse.
            foreach ($folder in Get-ChildItem -LiteralPath $entry.FullName -Force -ErrorAction Stop) {
                if (!$folder.PSIsContainer -or $folder.Name -cnotmatch '^doc-[A-Za-z0-9]{6}$' -or
                    ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw $unsafe }
                $files = @(Get-ChildItem -LiteralPath $folder.FullName -Force -ErrorAction Stop)
                if ($files.Count -gt 1) { throw $unsafe }
                foreach ($file in $files) {
                    if ($file.PSIsContainer -or $file.Name.StartsWith('.') -or $file.Name -match '[\\:\x00-\x1f]' -or
                        ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw $unsafe }
                }
                if ($ForRemoval) { $files; $folder }
            }
            continue
        }
        if ($entry.Name -notin $profiles -and !$contents.ContainsKey($entry.Name)) { throw $unsafe }
        $items = @(Get-ChildItem -LiteralPath $entry.FullName -Force -ErrorAction Stop)
        foreach ($child in $items) {
            if ($child.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw $unsafe }
            if ($contents.ContainsKey($entry.Name) -and ($child.PSIsContainer -or $child.Name -notin $contents[$entry.Name])) { throw $unsafe }
            if ($entry.Name -eq 'web-browser' -and (!$child.PSIsContainer -or $child.Name -notmatch '^[0-9a-f]{64}$')) { throw $unsafe }
        }
        if ($entry.Name -eq 'edge-profile' -and $items.Count -and ![IO.File]::Exists((Join-Path $entry.FullName 'Local State'))) { throw $unsafe }
        if ($ForRemoval) {
            if ($entry.Name -in $profiles) { Get-PrivateProfileContents $entry }
            elseif ($entry.Name -ne 'wsl') { $items }
        }
    }
    $names = @($entries | ForEach-Object { $_.Name })
    if ('setup-attempt.json' -in $names) {
        $raw = [IO.File]::ReadAllText((Join-Path $Root 'setup-attempt.json'))
        try { $attempt = $raw | ConvertFrom-Json -ErrorAction Stop }
        catch { if ($entries.Count -eq 1) { throw 'windows_setup_first_receipt_incomplete' }; throw }
        if (!$raw.Length -and $entries.Count -eq 1) { throw 'windows_setup_first_receipt_incomplete' }
        if ($attempt.id -notmatch '^[a-f0-9-]{36}$' -or $attempt.product -notmatch '^\{[a-f0-9-]{36}\}$' -or
            $attempt.priorPaths -isnot [array] -or $attempt.priorPaths.Count) { throw $unsafe }
    }
    if ('installation.json' -in $names) {
        $state = Get-Content -LiteralPath (Join-Path $Root 'installation.json') -Raw | ConvertFrom-Json
        if ($state.schema_version -ne 1 -or $state.distro_id -ne $config.distroId -or
            $state.installation_id -notmatch '^[a-f0-9-]{36}$' -or
            $state.installation_root_hash -ne (Get-DesktopRuntimeInstallationRootHash $Root)) { throw $unsafe }
    } elseif ('setup-attempt.json' -notin $names) {
        # Admitted updates temporarily remove installation.json. Only the
        # exact existing guest may resume from that state, not a new install.
        if ('wsl' -notin $names) { throw $unsafe }
        $distro = (Get-DesktopRuntimeDistroStatus).distro
        if (!$distro.present -or !(Test-DesktopRuntimeOwnershipMarkerJson $distro.ownership_marker_json) -or
            ($distro.ownership_marker_json | ConvertFrom-Json).installation_root_hash -ne
                (Get-DesktopRuntimeInstallationRootHash (Join-Path $Root 'wsl'))) { throw $unsafe }
    }
    if ($ForRemoval) { return $entries }
}

# Each worker can outlive its parent. Removal reserves all roles in one
# nonblocking pass, across sessions and custom roots for this user's distro.
function Enter-DesktopRuntimeOperation {
    param([ValidateSet('Setup','Prepare','Install','Repair','Remove')][string]$Role)
    $roles = if ($Role -eq 'Remove') { 'Setup','Prepare','Install','Repair' } else { $Role }
    $locks = @()
    try {
        foreach ($name in $roles) {
            $mutex = [Threading.Mutex]::new($false,"Global\MiraRuntime-$name-$([Environment]::UserName)")
            try { $held = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $held = $true }
            if (!$held) { $mutex.Dispose(); throw 'windows_application_running' }
            $locks += $mutex
        }
        # An interrupted first import may already have registered a distro
        # without the ownership marker. Restore before any conflict refusal,
        # but never race another installer that is still inside wsl --import.
        if ($Role -eq 'Prepare') {
            $probe = Enter-DesktopRuntimeOperation Install
            Exit-DesktopRuntimeOperation $probe
        } elseif ('Install' -in $roles) {
            $key = Open-DesktopWelcomeKey
            if ($key) { try { Restore-DesktopWelcome $key } finally { $key.Dispose() } }
        }
        return $locks
    } catch {
        Exit-DesktopRuntimeOperation $locks
        throw
    }
}

function Exit-DesktopRuntimeOperation {
    param($Locks)
    foreach ($mutex in $Locks) {
        $mutex.ReleaseMutex()
        $mutex.Dispose()
    }
}

function Protect-DesktopRuntimePrivateDirectory {
    param([Parameter(Mandatory = $true)][string]$Path)
    $item = Get-Item -LiteralPath $Path
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'windows_browser_profile_unsafe' }
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $owner = [IO.Directory]::GetAccessControl($Path, [Security.AccessControl.AccessControlSections]::Owner).GetOwner([Security.Principal.SecurityIdentifier])
    if ($owner.Value -ne $sid.Value) { $acl.SetOwner($sid) }
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($identity in @($sid, [Security.Principal.SecurityIdentifier]::new('S-1-5-18'))) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($identity, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
    }
    # Standard inheritance updates inherited child rules; explicit WSL VM and
    # app-container grants on its VHD are preserved, not reset or replaced.
    # Persist only modified access/owner sections; the provider Set-Acl path
    # can request audit privileges absent from ordinary desktop tokens.
    [IO.Directory]::SetAccessControl($Path, $acl)
}

function Protect-DesktopRuntimeStorage {
    param([Parameter(Mandatory = $true)][string]$InstallationRoot)
    $root = Get-DesktopRuntimeStorageRoot $InstallationRoot
    Protect-DesktopRuntimePrivateDirectory $root
    foreach ($name in @('web-browser', 'edge-profile')) {
        $path = Join-Path $root $name
        if (Test-Path -LiteralPath $path) {
            $item = Get-Item -LiteralPath $path
            if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'windows_browser_profile_unsafe' }
        }
        New-Item -ItemType Directory -Path $path -Force | Out-Null
        Protect-DesktopRuntimePrivateDirectory $path
    }
}

function Test-DesktopRuntimeInstallLocation {
    param([Parameter(Mandatory = $true)][string]$InstallationRoot, [Nullable[int64]]$RequiredFreeBytes = $null)

    $configuration = Get-DesktopRuntimeConfiguration
    $required = if ($null -eq $RequiredFreeBytes) { [int64]$configuration.minimumInstallFreeBytes } else { [int64]$RequiredFreeBytes }
    $full = [IO.Path]::GetFullPath($InstallationRoot)
    $root = [IO.Path]::GetPathRoot($full)
    if ([string]::IsNullOrWhiteSpace($root) -or $root.StartsWith("\\")) {
        return [pscustomobject]@{ status="fail"; failure_code="windows_install_location_unsupported"; detail="Choose a local Windows volume"; root=$full; free_bytes=0 }
    }
    $drive = [System.IO.DriveInfo]::new($root)
    if (-not $drive.IsReady -or $drive.DriveType -eq [IO.DriveType]::Network -or $drive.DriveType -eq [IO.DriveType]::CDRom) {
        return [pscustomobject]@{ status="fail"; failure_code="windows_install_location_unsupported"; detail="Choose a ready local Windows volume"; root=$full; free_bytes=0 }
    }
    if ([int64]$drive.AvailableFreeSpace -lt $required) {
        return [pscustomobject]@{ status="blocked"; failure_code="windows_install_space_insufficient"; detail="The selected location does not have enough free space"; root=$full; free_bytes=[int64]$drive.AvailableFreeSpace }
    }
    return [pscustomobject]@{ status="pass"; failure_code=$null; detail="Installation location is usable"; root=$full; free_bytes=[int64]$drive.AvailableFreeSpace }
}

function Test-DesktopShortcutRequested {
    return [Microsoft.Win32.Registry]::GetValue('HKEY_CURRENT_USER\Software\LocalAIDesktopRuntime', 'DesktopShortcutInstalled', 0) -eq 1
}
