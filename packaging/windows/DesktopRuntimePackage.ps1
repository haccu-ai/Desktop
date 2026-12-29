function Resolve-DesktopRuntimeOfflineRoot {
    param([Parameter(Mandatory = $true)][object]$Configuration, [string]$OfflineRoot = "")
    if ($Configuration.PSObject.Properties["embeddedOfflinePayload"] -and $Configuration.embeddedOfflinePayload) {
        $OfflineRoot = Join-Path $script:DesktopRuntimeModuleRoot "payload\offline"
        if (-not (Test-Path -LiteralPath (Join-Path $OfflineRoot "SHA256SUMS") -PathType Leaf)) {
            throw "windows_offline_payload_missing: Repair the offline MSI to restore its installation files"
        }
    }
    return $OfflineRoot
}

function Install-DesktopRuntimePackage {
    param(
        [Parameter(Mandatory = $true)][string]$PackagePath,
        [Parameter(Mandatory = $true)][string]$InstallLogPath,
        [Parameter(Mandatory = $true)][ValidatePattern('^[a-f0-9]{64}$')][string]$ExpectedSha256,
        [Parameter(Mandatory = $true)][string]$StatePath,
        [scriptblock]$CommandRunner = $null,
        [string]$ProgressPath = "",
        [scriptblock]$Checkpoint,
        [string]$OfflineRoot = ""
    )

    $configuration = Get-DesktopRuntimeConfiguration
    if (-not (Test-Path -LiteralPath $PackagePath -PathType Leaf)) {
        return [pscustomobject]@{ status="fail"; failure_code="windows_wsl_package_missing_linux_deb"; detail="The Linux application package is missing" }
    }
    if ([IO.Path]::GetExtension($PackagePath).ToLowerInvariant() -ne ".deb") {
        return [pscustomobject]@{ status="fail"; failure_code="windows_wsl_package_invalid"; detail="The Linux application payload must be a .deb package" }
    }
    $distroStatus = Get-DesktopRuntimeDistroStatus -CommandRunner $CommandRunner -SetupProbe:([bool]$ProgressPath)
    if (-not $distroStatus.distro.present -or -not $distroStatus.distro.ownership_marker_present -or -not (Test-DesktopRuntimeOwnershipMarkerJson $distroStatus.distro.ownership_marker_json)) {
        return [pscustomobject]@{ status="fail"; failure_code="wsl_distro_not_owned"; detail="The application-owned WSL2 runtime is unavailable" }
    }

    $linuxPackagePath = ConvertTo-DesktopRuntimeLinuxPath $PackagePath
    $quotedPackagePath = ConvertTo-DesktopRuntimeBashSingleQuoted $linuxPackagePath
    $quotedUser = ConvertTo-DesktopRuntimeBashSingleQuoted $configuration.runtimeUser
    $quotedDataRoot = ConvertTo-DesktopRuntimeBashSingleQuoted $configuration.dataRoot
    $quotedPackageRoot = ConvertTo-DesktopRuntimeBashSingleQuoted $configuration.packageRoot
    $quotedStatePath = ConvertTo-DesktopRuntimeBashSingleQuoted (ConvertTo-DesktopRuntimeLinuxPath $StatePath)
    $quotedNativeProbe = ConvertTo-DesktopRuntimeBashSingleQuoted (ConvertTo-DesktopRuntimeLinuxPath (Join-Path $env:SystemRoot "System32\cmd.exe"))
    $installScript = @'
set -eu
export DEBIAN_FRONTEND=noninteractive MIRA_WRAPPER_SETUP=1
package_path=$2
runtime_user=__RUNTIME_USER__
data_root=__DATA_ROOT__
package_root=__PACKAGE_ROOT__
expected_root=$1
state_path=__STATE_PATH__
# Only the admitted writer invalidates its old package claim. A refused update
# changes nothing; a failed/interrupted replacement must resume setup, not launch.
rm -f -- "$state_path"

# Use APT's machine-readable status channel, not localized log text.
# Keep normal output on fd 4 and return APT's own result, not the reader's.
progress_path=__PROGRESS_PATH__
run_apt() {
  if [[ -z "$progress_path" ]]; then "$@"; return; fi
  local rc kind name rest last=''
  {
    "$@" -o APT::Status-Fd=3 3>&1 >&4 | while IFS=: read -r kind name rest; do
      # dlstatus uses a file number, and dpkg-exec is a synthetic marker.
      if [[ "$kind" != pmstatus || "$name" == dpkg-exec || "$name" =~ ^[0-9]+$ ||
            ! "$name" =~ ^[a-z0-9][a-z0-9.+-]{1,47}$ ]]; then name=''; fi
      [[ "$name" != "$last" ]] || continue
      last=$name
      printf 'installingDesktop|%s|' "$name" > "$progress_path" || :
    done
    rc=${PIPESTATUS[0]}
  } 4>&1
  printf 'installingDesktop' > "$progress_path" || :
  return "$rc"
}

retry_apt() {
  attempts=0
  while true; do
    run_apt "$@" && return 0
    rc="$?"
    attempts="$((attempts + 1))"
    if [ "$attempts" -ge 6 ]; then return "$rc"; fi
    if fuser /var/lib/dpkg/lock-frontend >/dev/null 2>&1 || fuser /var/lib/dpkg/lock >/dev/null 2>&1; then
      sleep 10
      continue
    fi
    return "$rc"
  done
}

echo '::apt_install'
offline_root=__OFFLINE_ROOT__
source "${package_path%/*}/dependencies.sh"
if [[ -f "$package_stage/verified" ]]; then
  retry_apt apt-get "${mirror_options[@]}" install -y "${install_options[@]}" "$package_path"
elif [[ -n "$offline_root" ]] && ! apt-get "${local_only[@]}" -s install "${install_options[@]}" "$package_path" >/dev/null 2>&1; then
  __OFFLINE_INSTALL__
else
  retry_apt apt-get "${local_only[@]}" install -y "${install_options[@]}" "$package_path"
fi
echo '::runtime_user'
if ! id -u "$runtime_user" >/dev/null 2>&1; then
  useradd -m -s /bin/bash "$runtime_user"
fi
# Root admission may have created these parents before this account existed.
# Correct only this private runtime account's directories, never its contents.
runtime_home=$(getent passwd "$runtime_user" | cut -d: -f6)
test "$runtime_home" = "/home/$runtime_user" || { echo 'Unexpected runtime account home' >&2; exit 80; }
runtime_uid=$(id -u "$runtime_user")
runtime_gid=$(id -g "$runtime_user")
for directory in "$runtime_home" "$runtime_home/.local" "$runtime_home/.local/share" "$data_root"; do
  test ! -L "$directory" || { echo 'Runtime directory symlink refused' >&2; exit 80; }
  if test -e "$directory"; then
    owner=$(stat -c %u "$directory")
    test "$owner" = 0 || test "$owner" = "$runtime_uid" || { echo 'Foreign runtime directory owner refused' >&2; exit 80; }
  fi
done
install -d -m 0700 -o "$runtime_uid" -g "$runtime_gid" -- "$runtime_home" "$runtime_home/.local" "$runtime_home/.local/share" "$data_root"
echo '::wsl_configuration'
cat > /etc/wsl.conf <<WSLCONF
[boot]
systemd=true
[interop]
enabled=true
appendWindowsPath=true
[user]
default=$runtime_user
WSLCONF
echo '::native_interop'
# Let current WSL's own generated unit register Windows executables. The
# pinned older Ubuntu image disabled that entire unit with an obsolete condition.
test -f /run/systemd/generator/systemd-binfmt.service.d/override.conf || { echo 'Update WSL: vendor interoperability support is unavailable' >&2; exit 81; }
override_dir=/etc/systemd/system/systemd-binfmt.service.d
override_file=$override_dir/wsl.conf
test ! -L "$override_dir" && test ! -L "$override_file" || exit 81
install -d -m 0755 "$override_dir"
if test -e "$override_file"; then
  printf '[Unit]\nConditionVirtualization=\n' | cmp -s - "$override_file" || { echo 'Foreign interoperability override refused' >&2; exit 81; }
else
  printf '[Unit]\nConditionVirtualization=\n' > "$override_file"
fi
systemctl daemon-reload
systemctl start systemd-binfmt.service
echo '::readback'
test -x /usr/bin/local-llm-desktop
test -x "$package_root/node/bin/node"
test -f "$package_root/src/launcher.mjs"
test "$(stat -c '%U' "$data_root")" = "$runtime_user"
# A same-version repair must install these exact bytes, not accept an older
# self-consistent receipt merely because dpkg reports the version current.
cmp "$expected_root/release-files.json" "$package_root/release-files.json"
"$package_root/node/bin/node" "$package_root/scripts/verify-installed-tree.mjs" --root "$package_root"
'@
    $offlineLinuxRoot = if ($OfflineRoot) { ConvertTo-DesktopRuntimeLinuxPath $OfflineRoot } else { "" }
    $offlineCommand = if ($OfflineRoot) {
        $helper = Get-Content -LiteralPath (Join-Path $script:DesktopRuntimeModuleRoot "offline-apt.sh") -Raw
        "bash -s -- `"`$offline_root`" `"`$package_path`" <<'MIRA_OFFLINE_APT'`n" + $helper + "`nMIRA_OFFLINE_APT"
    } else { ":" }
    $installScript = $installScript.Replace("__OFFLINE_ROOT__", $(if ($OfflineRoot) { ConvertTo-DesktopRuntimeBashSingleQuoted $offlineLinuxRoot } else { "''" })).Replace("__OFFLINE_INSTALL__", $offlineCommand)
    $installScript = $installScript.Replace("__RUNTIME_USER__", $quotedUser)
    $installScript = $installScript.Replace("__DATA_ROOT__", $quotedDataRoot)
    $installScript = $installScript.Replace("__PACKAGE_ROOT__", $quotedPackageRoot).Replace("__STATE_PATH__", $quotedStatePath)
    $progressTarget = "''"
    if ($ProgressPath) {
        try { $progressTarget = ConvertTo-DesktopRuntimeBashSingleQuoted (ConvertTo-DesktopRuntimeLinuxPath $ProgressPath) }
        catch { } # Unmounted temp directories cannot provide component detail.
    }
    $installScript = $installScript.Replace("__PROGRESS_PATH__", $progressTarget)
    $payload = ConvertTo-DesktopRuntimeShellPayloadBase64 -ScriptText $installScript
    # Extract only the selected package's admission owner, Node and supervisor.
    # No vendor payload/model/native build; even first install uses the same lease.
    $resolver = ConvertTo-DesktopRuntimeShellPayloadBase64 (Get-Content -Raw -LiteralPath (Join-Path $script:DesktopRuntimeModuleRoot 'ubuntu-dependencies.sh'))
    # Acknowledge the last private inbox BEFORE allowing stage creation to
    # replace its identity. Even repeated interrupted attempts can retry this.
    $prior = Invoke-DesktopRuntimeWslCommand -Arguments @('-d',$configuration.distroId,'-u','root','--','bash','-c','if test -f /root/.haccu-preparing; then cat /root/.haccu-preparing; fi') -CommandRunner $CommandRunner
    if ($prior.exit_code -ne 0) { throw 'windows_maintenance_stage_invalid: Cannot check pending preparation' }
    foreach ($line in $prior.stdout) {
        if ($line -cmatch '^/(?:var/)?tmp/mira-package[.][a-zA-Z0-9]{8}$') { Remove-DesktopUbuntuInbox $line }
    }
    $stageScript = @'
set -euo pipefail
# The Windows Install mutex serializes callers; flock also excludes a
# surviving guest preparation. Never sweep /tmp or touch an admitted writer.
pending=/root/.haccu-preparing
exec 9>/root/.haccu-preparation-lock
flock -w 60 9
if [[ -f $pending ]]; then
  read -r old < "$pending"
  [[ $old =~ ^/(var/)?tmp/mira-package[.][a-zA-Z0-9]{8}$ ]]
  if [[ -d $old && ! -L $old && $(stat -c %u "$old") == 0 && -f $old/.preparing ]]; then
    rm -rf -- "$old"
  fi
fi
# WSL can stop during the Windows download. Keep the private stage across guest boots.
stage=$(mktemp -d /var/tmp/mira-package.XXXXXXXX)
touch "$stage/.preparing"
echo "$stage" > "$pending.new"
mv "$pending.new" "$pending"
trap 'rc=$?; if [ "$rc" -ne 0 ]; then rm -rf -- "$stage"; fi' EXIT
printf '%s' '__PAYLOAD__' | base64 -d > "$stage/install.sh"
printf '%s' '__RESOLVER__' | base64 -d > "$stage/dependencies.sh"
# Freeze the exact hash-verified input before MSI/source paths can be replaced.
cp -- __PACKAGE__ "$stage/package.deb"
if ! printf '%s  %s\n' '__SHA__' "$stage/package.deb" | sha256sum --check --status; then echo 'Package bytes changed after verification' >&2; exit 79; fi
dpkg-deb --fsys-tarfile "$stage/package.deb" | tar -x -f - -C "$stage" --wildcards -- '.__ROOT__/release-files.json' '.__ROOT__/node/bin/node' '.__ROOT__/src/*' '.__ROOT__/config/distribution/windows-browser.json' '.__ROOT__/build/phase2-supervisor/bin/mira-process-supervisor'
bash "$stage/dependencies.sh" check
printf '%s\n' "$stage"
'@
    $stageScript=$stageScript.Replace('__RESOLVER__',$resolver).Replace('__ROOT__',$configuration.packageRoot).Replace('__PAYLOAD__',$payload).Replace('__PACKAGE__',$quotedPackagePath).Replace('__SHA__',$ExpectedSha256)
    $stagePayload=ConvertTo-DesktopRuntimeShellPayloadBase64 $stageScript
    $write=Invoke-DesktopRuntimeWslCommand -Arguments @('-d',$configuration.distroId,'-u','root','--','bash','-lc',"printf '%s' '$stagePayload' | base64 -d | bash") -CommandRunner $CommandRunner
    if ($write.exit_code -ne 0) {
        $logParent=Split-Path -Parent $InstallLogPath
        if ($logParent) { New-Item -ItemType Directory -Path $logParent -Force | Out-Null }
        [IO.File]::WriteAllText($InstallLogPath,(Protect-DesktopRuntimeLogText ((@($write.stdout)+@($write.stderr)) -join "`n")),[Text.UTF8Encoding]::new($false))
        $code=if($write.exit_code -eq 79){'windows_wsl_package_manifest_mismatch'}else{'linux_package_install_failed'}
        return [pscustomobject]@{status='fail';failure_code=$code;detail='The verified package admission owner could not be staged';log_path=$InstallLogPath}
    }
    $stage=(@($write.stdout) | Where-Object { $_ -cmatch '^/var/tmp/mira-package[.][a-zA-Z0-9]{8}$' } | Select-Object -Last 1)
    if ([string]::IsNullOrWhiteSpace($stage)) { throw 'windows_maintenance_stage_invalid: No owned staging directory was returned' }
    # Only the private stage exists here. No mutating installer or owner is
    # running; on fetch failure it is safe to discard this exact stage.
    $fetch = !$OfflineRoot -and 'MIRA_DEPENDENCIES_REQUIRED' -cin @($write.stdout)
    try {
        if ($fetch) {
            [void][IO.Directory]::CreateDirectory((Split-Path -Parent $InstallLogPath))
            [IO.File]::WriteAllText($InstallLogPath,"::windows_dependencies`n")
            if ($Checkpoint) { & $Checkpoint 'download_dependencies' }
            Initialize-DesktopUbuntuDependencies $stage $configuration.distroId $ProgressPath $InstallLogPath $CommandRunner
        }
        # One Linux owner holds admission and supervises the actual installer child.
        # Parent disconnect cannot drop a lease around a surviving sibling apt job.
        $recoveryRoot = ConvertTo-DesktopRuntimeLinuxPath (Split-Path -Parent $StatePath)
        $systemPowerShell = ConvertTo-DesktopRuntimeLinuxPath (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe')
        $installArgs = @('-d',$configuration.distroId,'-u','root','--','env',"MIRA_WINDOWS_BROWSER_DATA_ROOT=$recoveryRoot","MIRA_SEARCH_RECOVERY_POWERSHELL=$systemPowerShell","$stage$($configuration.packageRoot)/node/bin/node","$stage$($configuration.packageRoot)/src/shims/desktop-maintenance.mjs",$configuration.dataRoot,"$stage$($configuration.packageRoot)",'--install')
        if ($ProgressPath) { [IO.File]::WriteAllText($ProgressPath,"installingDesktop") }
        if ($Checkpoint) { & $Checkpoint 'install_package' }
        $admit = Invoke-DesktopRuntimeWslCommand -Arguments @('-d',$configuration.distroId,'-u','root','--','bash',"$stage/dependencies.sh",'admit') -CommandRunner $CommandRunner
        if ($admit.exit_code -ne 0) { throw 'windows_maintenance_stage_invalid: Could not hand off verified stage' }
    } catch {
        $reason = $_.Exception.Message
        $clean = Invoke-DesktopRuntimeWslCommand -Arguments @('-d',$configuration.distroId,'-u','root','--','rm','-rf','--',$stage) -CommandRunner $CommandRunner
        if ($clean.exit_code -ne 0) { throw 'windows_maintenance_stage_cleanup_failed: Owned installer stage retained' }
        if ($reason -notmatch '^windows_dependency_[a-z_]+$') { throw }
        return [pscustomobject]@{ status='fail'; failure_code=$reason; detail='Ubuntu dependency preparation failed'; log_path=$InstallLogPath }
    }
    $install=Invoke-DesktopRuntimeWslCommand -Arguments $installArgs -CommandRunner $CommandRunner
    $retirementFailure = $null
    if ($install.exit_code -eq 3 -and ((@($install.stderr) -contains 'MIRA_INCARNATION_LIVE') -or
        (@($install.stderr) -contains 'MIRA_CONTAINMENT_CLEANUP_DEBT') -or
        (@($install.stderr) -contains 'MIRA_MAINTENANCE_DISCOVERY_RETAINED'))) {
        $profile = Join-Path (Split-Path -Parent $StatePath) 'edge-profile'
        $visible = Test-DesktopRuntimeWindowPresent $profile
        if (-not $visible) {
            $retireArgs = @('-d',$configuration.distroId,'-u','root','--','/usr/bin/python3','-I',
                "$stage$($configuration.packageRoot)/src/shims/retire-hidden-launcher.py",
                $configuration.dataRoot,$configuration.packageRoot,$configuration.runtimeUser)
            $retired = Invoke-DesktopRuntimeWslCommand -Arguments $retireArgs -CommandRunner $CommandRunner
            if ($retired.exit_code -eq 0) {
                $install=Invoke-DesktopRuntimeWslCommand -Arguments $installArgs -CommandRunner $CommandRunner
            } else {
                # The joined installer still owns cleanup. Report the helper failure afterwards.
                $retirementFailure = $retired
            }
        }
    }
    if ($install.exit_code -in @(0,3)) {
        $clean=Invoke-DesktopRuntimeWslCommand -Arguments @('-d',$configuration.distroId,'-u','root','--','rm','-rf','--',$stage) -CommandRunner $CommandRunner
        if ($clean.exit_code -ne 0) { throw 'windows_maintenance_stage_cleanup_failed: Owned installer stage retained' }
    }
    if ($null -ne $retirementFailure) { $install = $retirementFailure }
    $logParent = Split-Path -Parent $InstallLogPath
    if (-not [string]::IsNullOrWhiteSpace($logParent)) { New-Item -ItemType Directory -Path $logParent -Force | Out-Null }
    $logText = ((@($write.stdout) + @($write.stderr) + @($install.stdout) + @($install.stderr)) -join "`n") + "`n"
    if ($fetch) { [IO.File]::AppendAllText($InstallLogPath, (Protect-DesktopRuntimeLogText $logText)) }
    else { [IO.File]::WriteAllText($InstallLogPath, (Protect-DesktopRuntimeLogText $logText), [Text.UTF8Encoding]::new($false)) }
    if ($install.exit_code -ne 0) {
        if (@($install.stderr) -contains 'MIRA_INCARNATION_LIVE') {
            return [pscustomobject]@{ status="fail"; failure_code="windows_application_running"; detail="HACCU Desktop is running"; log_path=$InstallLogPath }
        }
        if (@($install.stderr) -contains 'MIRA_SEARCH_BROWSER_CLEANUP_DEBT') {
            return [pscustomobject]@{ status="fail"; failure_code="windows_search_cleanup_pending"; detail="HACCU Desktop could not verify that its search browser closed"; log_path=$InstallLogPath }
        }
        return [pscustomobject]@{ status="fail"; failure_code="linux_package_install_failed"; detail="The Linux application package could not be installed"; log_path=$InstallLogPath }
    }
    # Explicit -u readback/launch does not need a forced WSL restart. Releasing
    # admission permits a new app; never terminate that newly admitted work.
    $readbackCommand = "id -u '$($configuration.runtimeUser)' >/dev/null 2>&1 && test -x /usr/bin/local-llm-desktop && test -w '$($configuration.dataRoot)' && $quotedNativeProbe /d /c exit 0"
    $readback = Invoke-DesktopRuntimeWslCommand -Arguments @("-d",$configuration.distroId,"-u",$configuration.runtimeUser,"--","sh","-lc",$readbackCommand) -CommandRunner $CommandRunner
    if ($readback.exit_code -ne 0) {
        return [pscustomobject]@{ status="fail"; failure_code="linux_package_readback_failed"; detail="The installed Linux application did not pass read-back"; log_path=$InstallLogPath }
    }
    return [pscustomobject]@{ status="pass"; failure_code=$null; detail="The Linux application was installed or updated in place"; log_path=$InstallLogPath }
}
