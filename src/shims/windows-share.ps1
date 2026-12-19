$ErrorActionPreference = 'Stop'
function Show-MiraShare([string]$Path) {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $metadata = Join-Path $env:windir 'System32\WinMetadata'
    $refs = @('System.dll','System.Core.dll','System.Windows.Forms.dll','System.Drawing.dll',
        [Reflection.Assembly]::Load('System.Runtime.InteropServices.WindowsRuntime, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a').Location,
        [Reflection.Assembly]::Load('System.Runtime, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a').Location,
        [System.WindowsRuntimeSystemExtensions].Assembly.Location,
        "$metadata\Windows.Foundation.winmd", "$metadata\Windows.ApplicationModel.winmd",
        "$metadata\Windows.Storage.winmd", "$metadata\Windows.UI.winmd")
    $src = @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Windows.Forms;
using Windows.ApplicationModel.DataTransfer;
using Windows.Storage;
[ComImport, Guid("3A3DCD6C-3EAB-43DC-BCDE-45671CE800C8"),
 InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IShareInterop {
    [return: MarshalAs(UnmanagedType.IInspectable)]
    object GetForWindow(IntPtr window, ref Guid iid);
    void ShowShareUIForWindow(IntPtr window);
}
public static class MiraShare {
    public static string Show(string path) {
        // The Windows UI supervisor owns the physical deadline and process lifetime.
        var read = StorageFile.GetFileFromPathAsync(path);
        while (read.Status == Windows.Foundation.AsyncStatus.Started) System.Threading.Thread.Sleep(20);
        var file = read.GetResults();
        // WinRT requires a window on this STA, not Edge's cross-process HWND.
        using (var form = new Form()) {
            form.ShowInTaskbar = false;
            form.FormBorderStyle = FormBorderStyle.None;
            form.Opacity = 0;
            form.StartPosition = FormStartPosition.CenterScreen;
            form.Size = new System.Drawing.Size(1,1);
            form.Show(); form.BringToFront();
            form.Activate();
            var factory = (IShareInterop) WindowsRuntimeMarshal.GetActivationFactory(typeof(DataTransferManager));
            var iid = new Guid("A5CAEE9B-8708-49D1-8D36-67D25A8DA00C");
            var manager = (DataTransferManager) factory.GetForWindow(form.Handle,ref iid);
            string state = null;
            Action<string> finish = value => {
                if (System.Threading.Interlocked.CompareExchange(ref state,value,null) == null)
                    form.BeginInvoke(new Action(Application.ExitThread));
            };
            manager.DataRequested += (sender,args) => {
                var data = args.Request.Data;
                data.Properties.Title = file.Name;
                data.SetStorageItems(new IStorageItem[]{file},true);
                data.ShareCanceled += (s,e) => { finish("cancelled"); };
                data.ShareCompleted += (s,e) => { finish("chosen"); };
                data.Destroyed += (s,e) => { finish("unknown"); };
            };
            // Keep the owner alive until the recipient takes the package, not just until a tile is clicked.
            factory.ShowShareUIForWindow(form.Handle);
            Application.Run();
            return state ?? "unknown";
        }
    }
}
'@
    $settings = New-Object System.CodeDom.Compiler.CompilerParameters
    $settings.GenerateInMemory = $true
    $settings.ReferencedAssemblies.AddRange([string[]]$refs)
    $compiler = New-Object Microsoft.CSharp.CSharpCodeProvider
    try { $build = $compiler.CompileAssemblyFromSource($settings, $src) } finally { $compiler.Dispose() }
    if ($build.Errors.HasErrors) { throw ($build.Errors -join '; ') }
    $build.CompiledAssembly.GetType('MiraShare')::Show($Path)
}

# These describe choices Windows can offer, never individually callable destinations.
$sheet = @()
foreach ($entry in @(
    @('sheet-outlook','Microsoft.OutlookForWindows','8wekyb3d8bbwe'),
    @('sheet-whatsapp','5319275A.WhatsAppDesktop','cv1g1gvanyjgm'),
    @('sheet-phone','Microsoft.YourPhone','8wekyb3d8bbwe')
)) {
    try {
        $package = Get-AppxPackage -Name $entry[1] -ErrorAction Stop
        if ($package.PackageFamilyName -cne ($entry[1]+'_'+$entry[2])) { continue }
        $manifest = Get-AppxPackageManifest $package -ErrorAction Stop
        if ($manifest.SelectSingleNode("//*[local-name()='Extension' and @Category='windows.shareTarget']//*[local-name()='SupportsAnyFileType']")) {
            $sheet += $entry[0]
        }
    } catch { continue }
}
# Non-activating native counterpart of the startup card. Do not claim delivery.
function Show-DiscordPaste([string]$Path) {
    Add-Type -AssemblyName PresentationFramework
    $window = [Windows.Window]::new()
    try {
        $window.WindowStyle = 'None'
        $window.ResizeMode = 'NoResize'
        $window.ShowInTaskbar = $false
        $window.Topmost = $true
        $window.WindowStartupLocation = 'CenterScreen'
        $window.SizeToContent = 'WidthAndHeight'
        $window.AllowsTransparency = $true
        $window.Background = [Windows.Media.Brushes]::Transparent
        $card = [Windows.Controls.Border]::new()
        $card.CornerRadius = [Windows.CornerRadius]::new(9)
        $card.Padding = [Windows.Thickness]::new(13,11,13,11)
        $card.BorderThickness = [Windows.Thickness]::new(1)
        $card.BorderBrush = [Windows.SystemColors]::ActiveBorderBrush
        $card.Background = [Windows.SystemColors]::WindowBrush
        $label = [Windows.Controls.TextBlock]::new()
        $label.Foreground = [Windows.SystemColors]::WindowTextBrush
        $theme = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' -ErrorAction SilentlyContinue
        if ($theme -and $theme.AppsUseLightTheme -eq 0 -and ![Windows.SystemParameters]::HighContrast) {
            $card.Background = [Windows.Media.BrushConverter]::new().ConvertFromString('#181818')
            $card.BorderBrush = [Windows.Media.Brushes]::DimGray
            $label.Foreground = [Windows.Media.Brushes]::WhiteSmoke
        }
        $label.Text = 'Your file has been copied to the clipboard. Please choose the recipient in Discord and paste the file.'
        $label.TextWrapping = 'Wrap'
        $label.MaxWidth = 340
        $panel = [Windows.Controls.StackPanel]::new()
        [void]$panel.Children.Add($label)
        $ok = [Windows.Controls.Button]::new()
        $ok.Content = 'OK'
        $ok.IsDefault = $true
        $ok.HorizontalAlignment = 'Right'
        $ok.Padding = [Windows.Thickness]::new(14,4,14,4)
        $ok.Margin = [Windows.Thickness]::new(0,12,0,0)
        $ok.Add_Click({ $window.DialogResult = $true })
        [void]$panel.Children.Add($ok)
        $card.Child = $panel
        $window.Content = $card
        $check = [Windows.Forms.Clipboard]::GetFileDropList()
        if ($check.Count -ne 1 -or $check[0] -cne $Path) { throw 'Attachment changed' }
        [void]$window.ShowDialog()
    } finally {
        $window.Close()
    }
}
$targets = @{}
$folder = [Environment]::GetFolderPath('SendTo')
$shortcuts = New-Object -ComObject WScript.Shell
foreach ($item in Get-ChildItem -LiteralPath $folder -Filter '*.lnk' -ErrorAction SilentlyContinue) {
    $shortcut = $shortcuts.CreateShortcut($item.FullName)
    $path = $shortcut.TargetPath
    if (!$path -or !(Test-Path -LiteralPath $path -PathType Leaf)) { continue }
    foreach ($id in @('whatsapp','telegram','discord','reddit','x','email')) {
        if ($item.BaseName -match ('^'+$id+'(?:\s|$)') -and
            [IO.Path]::GetFileNameWithoutExtension($path) -ieq $id -and
            [IO.Path]::GetExtension($path) -ieq '.exe' -and !$shortcut.Arguments) {
            $targets[$id] = $item.FullName
        }
    }
}
# Exact registrations only. A real SendTo attachment handler takes precedence.
$apps = @{whatsapp='5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App';reddit='redditTV.Reddit_99kbdge22ed1a!App';discord='com.squirrel.Discord.Discord'}
try { $installed = @(Get-StartApps) } catch { $installed = @() }
foreach ($id in $apps.Keys) {
    if (!$targets.ContainsKey($id) -and @($installed | Where-Object { $_.AppID -ceq $apps[$id] }).Count -eq 1) {
        $key = if ($id -eq 'discord') { $id } else { 'app-' + $id }
        $targets[$key] = 'shell:AppsFolder\' + $apps[$id]
    }
}
# Outlook creates an account entry in a configured MAPI profile.
$profiles = 'HKCU:\Software\Microsoft\Office\16.0\Outlook\Profiles'
foreach ($profile in Get-ChildItem $profiles -ErrorAction SilentlyContinue) {
    $accounts = Join-Path $profile.PSPath '9375CFF0413111d3B88A00104B2A6676'
    if (Get-ChildItem $accounts -ErrorAction SilentlyContinue | Where-Object { $_.GetValue('Account Name') }) { $targets['email'] = 'MAPI' }
}
if ($miraRequest.kind -eq 'share-list') {
    $reply = @{operationId=$miraRequest.operationId;targets=(@($targets.Keys) + $sheet)}
} elseif ($miraRequest.kind -ceq 'share' -and $miraRequest.destination -ceq 'sheet') {
    if (!$sheet.Count -or ($miraRequest.requireOutlook -and $sheet -cnotcontains 'sheet-outlook')) { throw 'The recipient is unavailable' }
    $status = Show-MiraShare $miraRequest.path
    $reply = @{operationId=$miraRequest.operationId;status=$status}
} elseif ($miraRequest.kind -eq 'launch-app') {
    if ($miraRequest.destination -cnotin @('app-whatsapp','app-reddit') -or !$targets[$miraRequest.destination]) { throw 'The recipient is unavailable' }
    $shell = New-Object -ComObject Shell.Application
    $shell.ShellExecute($targets[$miraRequest.destination])
    $reply = @{operationId=$miraRequest.operationId;status='handed-off'}
} else {
    if ($miraRequest.destination -like 'app-*') { throw 'The recipient is unavailable' }
    $destination = $targets[$miraRequest.destination]
    if (!$destination) { throw 'The recipient is unavailable' }
    if ($destination -ceq 'shell:AppsFolder\com.squirrel.Discord.Discord') {
        if (![IO.File]::Exists($miraRequest.path)) { throw 'Missing attachment' }
        Add-Type -AssemblyName System.Windows.Forms
        $files = [Collections.Specialized.StringCollection]::new()
        [void]$files.Add($miraRequest.path)
        [Windows.Forms.Clipboard]::SetFileDropList($files)
        Add-Type -Namespace Mira -Name Win -MemberDefinition '[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h); [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);'
        $held = { try { $now = [Windows.Forms.Clipboard]::GetFileDropList(); $now.Count -eq 1 -and $now[0] -ceq $miraRequest.path } catch { $false } }
        (New-Object -ComObject Shell.Application).ShellExecute($destination)
        # Only a visible window of the registered per-user client counts; never replay the launch.
        $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
        $root = (Join-Path $env:LOCALAPPDATA 'Discord') + '\'
        $deadline = [DateTime]::UtcNow.AddSeconds(8)
        do {
            $client = @(Get-Process -Name Discord -ErrorAction SilentlyContinue | Where-Object {
                $_.SessionId -eq $session -and $_.MainWindowHandle -ne 0 -and [Mira.Win]::IsWindowVisible($_.MainWindowHandle) -and
                $_.Path -and $_.Path.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) })
            if ($client.Count) { break }
            Start-Sleep -Milliseconds 100
        } while ([DateTime]::UtcNow -lt $deadline)
        $status = 'uncertain'
        if ($client.Count -eq 1) {
            $handle = $client[0].MainWindowHandle
            [void]$shortcuts.AppActivate($client[0].Id)
            if ([Mira.Win]::GetForegroundWindow() -ne $handle) { [void][Mira.Win]::SetForegroundWindow($handle) }
            $focusDeadline = [DateTime]::UtcNow.AddSeconds(2)
            while ([Mira.Win]::GetForegroundWindow() -ne $handle -and [DateTime]::UtcNow -lt $focusDeadline) { Start-Sleep -Milliseconds 50 }
            if ([Mira.Win]::GetForegroundWindow() -eq $handle -and (& $held)) { $status = 'handed-off' }
        }
        if ($status -ceq 'handed-off') { Show-DiscordPaste $miraRequest.path }
    } elseif ($destination -eq 'MAPI') { $status = 'mail' }
    else {
        $shell = New-Object -ComObject Shell.Application
        $shell.ShellExecute($destination, ('"'+$miraRequest.path+'"'), '', 'open', 1)
        $status = 'handed-off'
    }
    $reply = @{operationId=$miraRequest.operationId;status=$status}
}
[Console]::Out.WriteLine(($reply | ConvertTo-Json -Compress))
