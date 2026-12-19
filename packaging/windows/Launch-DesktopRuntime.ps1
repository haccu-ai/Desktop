param(
    [string]$ModulePath = "",
    [string]$InstallationRoot = "",
    [string]$LaunchLogPath = "",
    [string]$SetupWindowPath = ""
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version 3.0
$utf8NoBom = [Text.UTF8Encoding]::new($false)
if ([string]::IsNullOrWhiteSpace($ModulePath)) { $ModulePath = Join-Path $PSScriptRoot "DesktopWslRuntime.psm1" }
if ([string]::IsNullOrWhiteSpace($InstallationRoot)) { $InstallationRoot = Join-Path $env:LOCALAPPDATA "LocalLLMDesktop" }
if ([string]::IsNullOrWhiteSpace($LaunchLogPath)) { $LaunchLogPath = Join-Path $InstallationRoot "logs\windows-wsl-launch.json" }

$result = [ordered]@{
    schema_version = 1
    status = "fail"
    failure_code = $null
    detail = $null
    preflight = [ordered]@{ status="not_run"; detail=$null }
    linux = [ordered]@{ status="not_run"; detail=$null }
    edge = [ordered]@{ status="not_run"; detail=$null }
    shutdown = [ordered]@{ status="not_run"; detail=$null }
}
$linuxProcess = $null
$edgeProcess = $null
$runtime = $null
$ownsDistro = $false
$reconnectOnly = $false
$configuration = $null

function Write-LaunchResult {
    if (!$storageChecked) { return }
    $parent = Split-Path -Parent $LaunchLogPath
    if (-not [string]::IsNullOrWhiteSpace($parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
    [IO.File]::WriteAllText($LaunchLogPath, (([pscustomobject]$result | ConvertTo-Json -Depth 12) + "`n"), $utf8NoBom)
}

# Only the process we launched may receive the early close. The existing
# finally block still joins WSL and checks shutdown receipts.
function Wait-DesktopWindow($edge, $linux, $identity) {
    $notice = Join-Path $InstallationRoot ("logs\exit-" + ([guid]$identity).ToString())
    $requested = $false
    while (-not $edge.HasExited -and ($null -eq $linux -or -not $linux.HasExited)) {
        if (-not $requested -and [IO.File]::Exists($notice)) {
            try {
                $edge.Refresh()
                if (-not $edge.HasExited) { $requested = $edge.CloseMainWindow() }
            } catch [System.InvalidOperationException] { if (-not $edge.HasExited) { throw } }
        }
        Start-Sleep -Milliseconds 150
    }
    if ([IO.File]::Exists($notice)) { Remove-Item -LiteralPath $notice -ErrorAction SilentlyContinue }
}
function Get-ApplicationWindowSize {
    param($WorkArea)
    # Mirror desktop-window.mjs and fitFirstRunSize: navigation, page, chrome.
    # Saved width/height are never restored.
    $width = 288 + 900 + 32
    $height = 850
    if ($WorkArea -and $WorkArea.Width -gt 0 -and $WorkArea.Height -gt 0) {
        $w = [int][Math]::Floor([double]$WorkArea.Width)
        $h = [int][Math]::Floor([double]$WorkArea.Height)
        $width = [Math]::Min($width, [Math]::Min($w, [Math]::Max(640, $w - 96)))
        $height = [Math]::Min($height, [Math]::Min($h, [Math]::Max(600, $h - 96)))
    }
    "--window-size=$width,$height"
    if ($WorkArea -and $WorkArea.Width -gt 0 -and $WorkArea.Height -gt 0) {
        $x = [int][Math]::Floor([double]$WorkArea.Left + ($w - $width) / 2)
        $y = [int][Math]::Floor([double]$WorkArea.Top + ($h - $height) / 2)
        "--window-position=$x,$y"
    }
}

function Open-ApplicationWindow {
    param([Parameter(Mandatory = $true)][string]$Url)
    $workArea = $null
    try {
        Add-Type -AssemblyName PresentationFramework
        # WPF reports logical units, matching Edge even on a scaled desktop.
        $workArea = [Windows.SystemParameters]::WorkArea
    } catch {}
    $additionalArguments = @(Get-ApplicationWindowSize $workArea)
    if (-not [string]::IsNullOrWhiteSpace($env:LOCAL_LLM_BROWSER_DEBUG_PORT)) {
        $debugPort = 0
        if (-not [int]::TryParse($env:LOCAL_LLM_BROWSER_DEBUG_PORT, [ref]$debugPort) -or $debugPort -lt 1 -or $debugPort -gt 65535) {
            throw "windows_browser_debug_port_invalid: The optional browser debugging port is invalid"
        }
        $additionalArguments += "--remote-debugging-port=$debugPort"
    }
    return Start-DesktopRuntimeEdgeApp `
        -Url ([uri]$Url) `
        -ProfileDirectory (Join-Path $InstallationRoot "edge-profile") `
        -AdditionalArguments $additionalArguments
}

# The main thread can block in preflight or WSL. Give WPF its own STA and
# dispatcher; stopping the frame wakes it without a timer or a second process.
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

function Show-DesktopRuntimeStartupIndicator {
    param([switch]$ShuttingDown)
    if (($SetupWindowPath -and !$ShuttingDown) -or $env:OS -ne 'Windows_NT') { return }
    $worker = $null
    $space = $null
    try {
        $iconPath = Get-DesktopRuntimeBrandIcon
        $state = [hashtable]::Synchronized(@{ ShuttingDown = [bool]$ShuttingDown; Closing = $false; Frame = $null })
        $space = [runspacefactory]::CreateRunspace()
        $space.ApartmentState = 'STA'
        $space.ThreadOptions = 'ReuseThread'
        $space.Open()
        $worker = [powershell]::Create()
        $worker.Runspace = $space
        [void]$worker.AddScript({
            param($state, $iconPath)
            $ErrorActionPreference = 'Stop'
            Add-Type -AssemblyName PresentationFramework
            if ($state.Closing) { return }
            $window = [Windows.Window]::new()
            try {
                $window.WindowStyle = 'None'
                $window.ResizeMode = 'NoResize'
                $window.ShowActivated = $false
                $window.ShowInTaskbar = $false
                $window.Focusable = $false
                $window.WindowStartupLocation = 'CenterScreen'
                $window.SizeToContent = 'WidthAndHeight'
                # Native counterpart of UI Style Central .mira-dialog--loading.
                $window.AllowsTransparency = $true
                $window.Background = [Windows.Media.Brushes]::Transparent
                $card = [Windows.Controls.Border]::new()
                $card.CornerRadius = [Windows.CornerRadius]::new(12)
                $card.Padding = [Windows.Thickness]::new(27,21,27,21)
                $card.BorderThickness = [Windows.Thickness]::new(1)
                $card.BorderBrush = [Windows.SystemColors]::ActiveBorderBrush
                $card.Background = [Windows.SystemColors]::WindowBrush
                $ink = [Windows.SystemColors]::WindowTextBrush
                if (![Windows.SystemParameters]::HighContrast) {
                    $card.Background = [Windows.Media.BrushConverter]::new().ConvertFromString('#181818')
                    $card.BorderBrush = [Windows.Media.Brushes]::DimGray
                    $ink = [Windows.Media.Brushes]::WhiteSmoke
                }
                $panel = [Windows.Controls.StackPanel]::new()
                $panel.Orientation = 'Vertical'
                if ($iconPath) {
                    try {
                        $frames = [Windows.Media.Imaging.BitmapDecoder]::Create([Uri]::new($iconPath), 'PreservePixelFormat', 'OnLoad').Frames
                        $best = $frames | Sort-Object PixelWidth -Descending | Select-Object -First 1
                        $logo = [Windows.Controls.Image]::new()
                        $logo.Source = $best
                        $logo.Width = $logo.Height = 64
                        $logo.HorizontalAlignment = 'Center'
                        $logo.Margin = [Windows.Thickness]::new(0,0,0,12)
                        [Windows.Media.RenderOptions]::SetBitmapScalingMode($logo, 'HighQuality')
                        [void]$panel.Children.Add($logo)
                    } catch {
                        # Wording and spinner remain without the logo.
                    }
                }
                $label = [Windows.Controls.TextBlock]::new()
                $label.Text = if ($state.ShuttingDown) { 'HACCU is closing down' + [char]0x2026 } else { 'HACCU is starting up' + [char]0x2026 }
                $label.Foreground = $ink
                $label.HorizontalAlignment = 'Center'
                $label.FontSize = 16
                $pulse = [Windows.Media.Animation.DoubleAnimation]::new(1, 0.45, [Windows.Duration]::new([TimeSpan]::FromMilliseconds(1400)))
                $pulse.AutoReverse = $true
                $pulse.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever
                $pulse.EasingFunction = [Windows.Media.Animation.SineEase]::new()
                if ([Windows.SystemParameters]::ClientAreaAnimation) { $label.BeginAnimation([Windows.UIElement]::OpacityProperty, $pulse) }
                $ring = [Windows.Shapes.Ellipse]::new()
                $ring.Width = $ring.Height = 22
                $ring.HorizontalAlignment = 'Center'
                $ring.Margin = [Windows.Thickness]::new(0,12,0,0)
                $ring.Stroke = $ink
                $ring.StrokeThickness = 2
                $ring.StrokeDashArray = [Windows.Media.DoubleCollection]::new()
                $ring.StrokeDashArray.Add(23)
                $ring.StrokeDashArray.Add(9)
                $spin = [Windows.Media.RotateTransform]::new(0,11,11)
                $ring.RenderTransform = $spin
                $motion = [Windows.Media.Animation.DoubleAnimation]::new()
                $motion.From = 0
                $motion.To = 360
                $motion.Duration = [Windows.Duration]::new([TimeSpan]::FromMilliseconds(900))
                $motion.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever
                $spin.BeginAnimation([Windows.Media.RotateTransform]::AngleProperty, $motion)
                [void]$panel.Children.Add($label)
                [void]$panel.Children.Add($ring)
                $card.Child = $panel
                $window.Content = $card
                $frame = [Windows.Threading.DispatcherFrame]::new()
                $state.Frame = $frame
                if ($state.Closing) { return }
                $window.Add_Closed({ $frame.Continue = $false })
                $window.Show()
                [Windows.Threading.Dispatcher]::PushFrame($frame)
            } finally {
                $window.Close()
                $window.Dispatcher.InvokeShutdown()
            }
        }.ToString()).AddArgument($state).AddArgument($iconPath)
        $task = $worker.BeginInvoke()
        return @{ State = $state; Worker = $worker; Space = $space; Task = $task }
    } catch {
        # Feedback is optional; a desktop or WPF failure must not prevent launch.
        if ($worker) { $worker.Dispose() }
        if ($space) { $space.Dispose() }
    }
}

function Close-DesktopRuntimeStartupIndicator {
    param($Indicator)
    if (!$Indicator -or $Indicator.State.Closing) { return }
    $Indicator.State.Closing = $true
    try {
        $frame = $Indicator.State.Frame
        if ($null -ne $frame) { $frame.Continue = $false }
        [void]$Indicator.Worker.EndInvoke($Indicator.Task)
    } catch {
        # Do not replace the application's result with a display error.
    } finally {
        $Indicator.Worker.Dispose()
        $Indicator.Space.Dispose()
    }
}

function Get-PackagedLinuxRuntimeState {
    $manifestPath = Join-Path $PSScriptRoot "linux-package.json"
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
        throw "windows_wsl_package_manifest_missing: The Linux package manifest is unavailable"
    }
    $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    if ([int]$manifest.schemaVersion -ne 1 `
        -or ($manifest.file -as [string]) -ne [IO.Path]::GetFileName(($manifest.file -as [string])) `
        -or ($manifest.sha256 -as [string]) -notmatch '^[a-f0-9]{64}$' `
        -or [int64]$manifest.bytes -le 0) {
        throw "windows_wsl_package_manifest_invalid: The Linux package manifest is invalid"
    }
    $packagePath = Join-Path (Join-Path $PSScriptRoot "payload\linux") ($manifest.file -as [string])
    $packageItem = Get-Item -LiteralPath $packagePath -ErrorAction Stop
    if ($packageItem.Length -ne [int64]$manifest.bytes) {
        throw "windows_wsl_package_manifest_mismatch: The packaged Linux runtime has an unexpected size"
    }
    $statePath = Join-Path $InstallationRoot "installation.json"
    $state = if (Test-Path -LiteralPath $statePath -PathType Leaf) { Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json } else { $null }
    return [pscustomobject]@{
        current = -not (Test-Path -LiteralPath (Join-Path $InstallationRoot "repair.pending")) -and $null -ne $state -and ($state.package_sha256 -as [string]) -eq ($manifest.sha256 -as [string])
        manifest = $manifest
        state = $state
    }
}

$storageChecked = $false
$duplicateLaunch = $false
$launchGuard = $null
$indicator = $null
try {
    Import-Module -Name $ModulePath -Force
    # Hold the named kernel object until this launcher finishes shutdown. Creation
    # is atomic even while the first launcher is still waiting for WSL to start.
    $launchName = "Local\MiraLaunch-" + (Get-DesktopRuntimeInstallationRootHash $InstallationRoot)
    $firstLaunch = $false
    $launchGuard = [Threading.Mutex]::new($false, $launchName, [ref]$firstLaunch)
    if (-not $firstLaunch) {
        $duplicateLaunch = $true
        $launchGuard.Dispose()
        # Only the unique Edge app for this installation in our session.
        # During startup there may be no window yet; the owner opens it.
        try {
            . (Join-Path $PSScriptRoot "windows-window-owner.ps1")
            $profilePath = Join-Path ([IO.Path]::GetFullPath($InstallationRoot)) "edge-profile"
            $owner = Get-MiraWindowOwner -ProfileDirectory $profilePath -Unique
            [void]$owner.Reclaim()
        } catch { Write-Verbose "Desktop activation unavailable" }
        exit 0
    }
    $indicator = Show-DesktopRuntimeStartupIndicator
    $configuration = Get-DesktopRuntimeConfiguration
    $InstallationRoot = Get-DesktopRuntimeStorageRoot $InstallationRoot
    $packagedRuntime = Get-PackagedLinuxRuntimeState
    $storageChecked = $null -ne $packagedRuntime.state
    if (-not $packagedRuntime.current) {
        $setupScript = Join-Path $PSScriptRoot "Setup-DesktopRuntime.ps1"
        $setupArguments = @(
            "-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass",
            "-File", $setupScript,
            "-InstallationRoot", $InstallationRoot,
            "-LaunchWhenReady"
        )
        $setupInfo = [Diagnostics.ProcessStartInfo]::new()
        $setupInfo.FileName = Join-Path $PSHOME "powershell.exe"
        $setupInfo.Arguments = ConvertTo-DesktopRuntimeArgumentString $setupArguments
        $setupInfo.UseShellExecute = $false
        $setupInfo.CreateNoWindow = $true
        Close-DesktopRuntimeStartupIndicator $indicator
        $setupProcess = [Diagnostics.Process]::Start($setupInfo)
        $setupProcess.Dispose()
        $result.status = "pass"
        $result.detail = "Linux application update preparation started"
        $result.linux.status = "updating"
        $result.linux.detail = "The packaged Linux application is newer than the installed runtime"
        Write-LaunchResult
        exit 0
    }
    $preflight = Invoke-DesktopRuntimePreflight -InstallationRoot $InstallationRoot -RequiredFreeBytes 0
    $result.preflight.status = $preflight.classification.status
    $result.preflight.detail = $preflight.classification.detail
    if ($preflight.classification.status -ne "pass") { throw "$($preflight.classification.failure_code): $($preflight.classification.detail)" }
    if ($preflight.classification.distro_status -ne "owned") { throw "wsl_runtime_not_installed: Install the private runtime first" }
    $marker = $preflight.distro.ownership_marker_json | ConvertFrom-Json
    $expectedRootHash = Get-DesktopRuntimeInstallationRootHash (Join-Path $InstallationRoot "wsl")
    if ($marker.installation_root_hash -ne $expectedRootHash -or $marker.installation_id -ne $packagedRuntime.state.installation_id) { throw "wsl_distro_installation_mismatch: The owned runtime belongs to a different installation location" }
    $ownsDistro = $true

    # Ownership was established above. Secure storage before any app/IPC write.
    Protect-DesktopRuntimeStorage -InstallationRoot $InstallationRoot

    $running = Get-RunningApplicationRuntime
    if ($null -ne $running) {
        $reconnectOnly = $true
        $runtime = $running.runtime
        $result.linux.status = "pass"
        $result.linux.detail = "Reusing the running Linux application"
        $edgeProcess = Open-ApplicationWindow -Url $running.url
        Close-DesktopRuntimeStartupIndicator $indicator
        $result.edge.status = "pass"
        $result.edge.detail = "Microsoft Edge app window opened for the running application"
        $result.status = "pass"
        $result.detail = "Application window is open"
        Write-LaunchResult
        if ($SetupWindowPath) { [IO.File]::WriteAllText($SetupWindowPath, [string]$edgeProcess.Id) }
        Wait-DesktopWindow $edgeProcess $null $runtime.incarnationId
        $result.detail = "Reconnected application window closed"
    } else {
        $launchStartedUtc = [DateTime]::UtcNow.AddSeconds(-2)
        $arguments = @(
            "-d", $configuration.distroId,
            "-u", $configuration.runtimeUser,
            "--", "env",
            "MIRA_WINDOWS_USER_HOME=$(ConvertTo-DesktopRuntimeLinuxPath $env:USERPROFILE)",
            "MIRA_WINDOWS_BROWSER_HOST=$(ConvertTo-DesktopRuntimeLinuxPath $PSScriptRoot)",
            "MIRA_WINDOWS_BROWSER_DATA_ROOT=$(ConvertTo-DesktopRuntimeLinuxPath $InstallationRoot)",
            "MIRA_SEARCH_RECOVERY_POWERSHELL=$(ConvertTo-DesktopRuntimeLinuxPath (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'))",
            "LOCAL_LLM_NO_BROWSER=1",
            "LOCAL_LLM_EXTERNAL_BROWSER=1",
            "LOCAL_LLM_DATA_DIR=$($configuration.dataRoot)",
            "/usr/bin/local-llm-desktop", "--no-browser"
        )
        $startInfo = [Diagnostics.ProcessStartInfo]::new()
        $startInfo.FileName = "wsl.exe"
        $startInfo.Arguments = ConvertTo-DesktopRuntimeArgumentString $arguments
        $startInfo.UseShellExecute = $false
        $startInfo.CreateNoWindow = $true
        $linuxProcess = [Diagnostics.Process]::new()
        $linuxProcess.StartInfo = $startInfo
        [void]$linuxProcess.Start()
        $result.linux.status = "starting"
        $result.linux.detail = "Linux application process started"

        $deadline = [DateTime]::UtcNow.AddSeconds(120)
        while ([DateTime]::UtcNow -lt $deadline) {
            if ($linuxProcess.HasExited) {
                $running = Get-RunningApplicationRuntime
                if ($null -ne $running) {
                    $reconnectOnly = $true
                    $runtime = $running.runtime
                    break
                }
                throw "windows_wsl_application_start_failed: The Linux application stopped during startup"
            }
            $running = Get-RunningApplicationRuntime -IncludeBlocked
            if ($null -ne $running) {
                $candidateStartedAt = [DateTimeOffset]::MinValue
                if ([DateTimeOffset]::TryParse(($running.runtime.startedAt -as [string]), [ref]$candidateStartedAt) -and $candidateStartedAt.UtcDateTime -ge $launchStartedUtc) {
                    $runtime = $running.runtime
                    break
                }
            }
            Start-Sleep -Milliseconds 500
        }
        if ($null -eq $runtime) { throw "windows_wsl_application_start_timeout: The application did not publish its local startup address" }
        $result.linux.status = "pass"
        $result.linux.detail = if ($reconnectOnly) { "Reusing the running Linux application" } else { "Linux application startup endpoint is ready" }

        $windowUrl = $running.url
        $edgeProcess = Open-ApplicationWindow -Url $windowUrl
        Close-DesktopRuntimeStartupIndicator $indicator
        $result.edge.status = "pass"
        $result.edge.detail = "Microsoft Edge app window opened"
        $result.status = "pass"
        $result.detail = "Application window is open"
        Write-LaunchResult
        if ($SetupWindowPath) { [IO.File]::WriteAllText($SetupWindowPath, [string]$edgeProcess.Id) }

        Wait-DesktopWindow $edgeProcess $linuxProcess $runtime.incarnationId
        if ($linuxProcess.HasExited -and -not $edgeProcess.HasExited -and -not $reconnectOnly) {
            [void]$edgeProcess.CloseMainWindow()
            if (-not $edgeProcess.WaitForExit(3000)) { Stop-Process -Id $edgeProcess.Id -Force -ErrorAction SilentlyContinue }
        }
        $result.detail = if ($reconnectOnly) { "Reconnected application window closed" } else { "Application closed cleanly" }
    }
} catch {
    $result.status = "fail"
    $result.detail = Protect-DesktopRuntimeLogText $_.Exception.Message
    if ($result.detail -match '^([a-z0-9_]+):') { $result.failure_code = $Matches[1] }
    else { $result.failure_code = "windows_wsl_launch_failed" }
    if ($null -ne $edgeProcess -and -not $edgeProcess.HasExited) {
        [void]$edgeProcess.CloseMainWindow()
        if (-not $edgeProcess.WaitForExit(3000)) { Stop-Process -Id $edgeProcess.Id -Force -ErrorAction SilentlyContinue }
    }
} finally {
    Close-DesktopRuntimeStartupIndicator $indicator
    $closingIndicator = $null
    if ($ownsDistro -and -not $reconnectOnly) {
        if ($null -ne $edgeProcess) { $closingIndicator = Show-DesktopRuntimeStartupIndicator -ShuttingDown }
        if ($null -ne $runtime -and $null -ne $linuxProcess -and -not $linuxProcess.HasExited) {
            Request-ApplicationExit ($runtime.progressUrl -as [string]) ($runtime.incarnationId -as [string])
            Request-ApplicationExit ($runtime.publicUrl -as [string]) ($runtime.incarnationId -as [string])
        }
        $applicationSettled = $true
        if ($null -ne $linuxProcess -and -not $linuxProcess.HasExited) { $applicationSettled = $linuxProcess.WaitForExit(30000) }
        if ($null -ne $linuxProcess -and $applicationSettled -and $linuxProcess.ExitCode -ne 0) {
            $applicationSettled = $false
            $result.status = "fail"
            if ([string]::IsNullOrWhiteSpace($result.failure_code)) {
                $result.failure_code = "windows_wsl_application_exit_failed"
                $result.detail = "The Linux application exited unsuccessfully (exit $($linuxProcess.ExitCode))"
            } else {
                $result.detail += "; Linux application exit $($linuxProcess.ExitCode)"
            }
        }
        # The joined real launcher exit is testimony of its own app.stop. A
        # subsequent owner may now hold the same data root; never stop its guest.
        if ($applicationSettled) {
            $result.shutdown.status = "pass"
            $result.shutdown.detail = "Application processes were stopped"
        } else {
            $result.status = "fail"
            if ([string]::IsNullOrWhiteSpace($result.failure_code)) {
                $result.failure_code = "windows_wsl_application_stop_failed"
                $result.detail = "The application did not settle cleanly"
            }
            $result.shutdown.status = "fail"
            $result.shutdown.detail = "The application did not settle cleanly"
        }
    } elseif ($reconnectOnly) {
        $result.shutdown.status = "pass"
        $result.shutdown.detail = "The existing application remains owned by its original launch session"
    }
    if (-not $duplicateLaunch) {
        try { Write-LaunchResult } finally {
            if ($launchGuard) { $launchGuard.Dispose() }
            Close-DesktopRuntimeStartupIndicator $closingIndicator
        }
    }
}

if ($result.status -eq "pass") { exit 0 }
if ($SetupWindowPath -and $result.failure_code -eq "windows_wsl_application_start_failed" -and
    $linuxProcess.ExitCode -eq 1) { exit 75 }
exit 1
