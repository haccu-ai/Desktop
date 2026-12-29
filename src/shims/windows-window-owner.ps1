# Only the application window in our dedicated WSL distribution may own a
# chooser or a Windows shell handoff; never attach to another active app.
Add-Type -AssemblyName System.Windows.Forms
if (-not ("MiraWindowOwner" -as [type])) {
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;
public sealed class MiraWindowOwner : IWin32Window {
    public IntPtr Handle { get; private set; }
    public MiraWindowOwner(IntPtr handle) { Handle = handle; }
    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, IntPtr processId);
    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")]
    private static extern bool AttachThreadInput(uint caller, uint foreground, bool attach);
    private delegate bool Visit(IntPtr hwnd, IntPtr data);
    [DllImport("user32.dll")]
    private static extern bool EnumWindows(Visit visitor, IntPtr data);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hwnd, System.Text.StringBuilder text, int length);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")]
    private static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint message,
        IntPtr size, IntPtr icon, uint flags, uint milliseconds, out IntPtr previous);
    public static void SetAppIcon(IntPtr hwnd, uint processId, IntPtr icon, bool detach) {
        // WM_SETICON on this window only, never the shared WSLg window class.
        if (hwnd == IntPtr.Zero || icon == IntPtr.Zero) return;
        for (int size = 1; size >= 0; --size) {
            uint pid;
            IntPtr previous;
            if (GetWindowThreadProcessId(hwnd, out pid) == 0 || pid != processId) return;
            var slot = new IntPtr(size);
            // If shutdown timed out, detach only our own borrowed handle.
            if (detach && (SendMessageTimeout(hwnd, 0x7F, slot, IntPtr.Zero, 3, 250,
                    out previous) == IntPtr.Zero || previous != icon)) continue;
            if (SendMessageTimeout(hwnd, 0x80, slot, detach ? IntPtr.Zero : icon, 3, 250,
                    out previous) == IntPtr.Zero) return;
        }
    }
    public static IntPtr[] MatchingWindows(uint processId, string expectedTitle) {
        var found = new System.Collections.Generic.List<IntPtr>();
        var title = new System.Text.StringBuilder(512);
        if (!EnumWindows(delegate(IntPtr hwnd, IntPtr unused) {
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (pid == processId && IsWindowVisible(hwnd) &&
                GetWindowText(hwnd, title, title.Capacity) > 0 &&
                title.ToString() == expectedTitle)
                found.Add(hwnd);
            return true;
        }, IntPtr.Zero)) throw new InvalidOperationException("Window enumeration failed");
        return found.ToArray();
    }
    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")]
    private static extern bool ShowWindowAsync(IntPtr window, int command);
    // The external browser is not ours. Request activation only for the app
    // and let Windows decide; never attach input queues for this handoff.
    [DllImport("shlwapi.dll", CharSet=CharSet.Unicode)]
    private static extern int AssocQueryString(uint flags, uint key, string protocol,
        string verb, System.Text.StringBuilder value, ref uint size);

    // Windows owns the HTTPS association. Never take focus back from an
    // unrelated foreground app, even if it was already active at callback time.
    private static bool IsBrowser(IntPtr window) {
        uint pid, size = 2048;
        var exe = new System.Text.StringBuilder((int)size);
        const uint IsProtocol = 0x1000, Executable = 2;
        if (GetWindowThreadProcessId(window, out pid) == 0 ||
            AssocQueryString(IsProtocol, Executable, "https", "open", exe, ref size) != 0) return false;
        try {
            using (var process = System.Diagnostics.Process.GetProcessById((int)pid)) {
                return String.Equals(process.MainModule.FileName, exe.ToString(), StringComparison.OrdinalIgnoreCase);
            }
        } catch (Exception) { return false; }
    }

    // Only the HACCU HWND carries the handoff between the two short-lived helpers.
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    private static extern bool SetProp(IntPtr h,string key,IntPtr value);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    private static extern IntPtr RemoveProp(IntPtr h,string key);
    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int w,int height,uint flags);
    public IntPtr OpenLogin(string target,string key) {
        var before = new System.Collections.Generic.Dictionary<IntPtr,bool>();
        if (Handle == IntPtr.Zero || Handle != GetForegroundWindow() ||
            !EnumWindows(delegate(IntPtr h,IntPtr unused) {
                before[h] = IsIconic(h); return true;
            },IntPtr.Zero)) return OpenShellItem(target);
        var result = OpenShellItem(target);
        if (result.ToInt64() > 32) {
            for (int i=0;i<80;i++) {
                var h = GetForegroundWindow();
                if (h != IntPtr.Zero && h != Handle && IsBrowser(h)) {
                    // Yield only our own window, once. Never activate or reposition
                    // the browser, the security prompt or an unrelated foreground app.
                    SetWindowPos(Handle,h,0,0,0,0,0x13);
                    bool small;
                    int mode = !before.TryGetValue(h,out small) ? 1 : small ? 2 : 0;
                    uint pid;
                    // A reused browser also needs an identity for returning focus.
                    if (GetWindowThreadProcessId(h,out pid) != 0) {
                        SetProp(Handle,key+"pid",new IntPtr(pid));
                        if (mode != 0) SetProp(Handle,key+"mode",new IntPtr(mode));
                        SetProp(Handle,key,h);
                    }
                    break;
                }
                System.Threading.Thread.Sleep(50);
            }
        }
        return result;
    }
    public IntPtr TakeLogin(string key,bool success,out int mode) {
        var h = RemoveProp(Handle,key);
        var pid = RemoveProp(Handle,key+"pid");
        mode = RemoveProp(Handle,key+"mode").ToInt32();
        uint now;
        if (!success || h == IntPtr.Zero || GetWindowThreadProcessId(h,out now)==0 ||
            pid.ToInt64()!=now || !IsBrowser(h) || !IsWindowVisible(h) || IsIconic(h)) return IntPtr.Zero;
        return h;
    }
    public bool StillLogin(IntPtr h) {
        var top = GetForegroundWindow();
        var title = new System.Text.StringBuilder(256);
        return (top == Handle || top == h) && GetWindowText(h,title,title.Capacity)>0 &&
            title.ToString().StartsWith("Authentication successful",StringComparison.Ordinal);
    }
    public void MinimizeLogin(IntPtr h) {
        if (StillLogin(h)) ShowWindowAsync(h,7);
    }

    public bool Reclaim() {
        return Reclaim(IntPtr.Zero);
    }
    public bool Reclaim(IntPtr login) {
        if (Handle == IntPtr.Zero) return false;
        var thread = GetWindowThreadProcessId(Handle, IntPtr.Zero);
        var original = GetForegroundWindow();
        if (login != IntPtr.Zero && !StillLogin(login)) return false;
        if (thread == 0 || (original != Handle && !IsBrowser(original)) ||
            GetForegroundWindow() != original) return false;
        if (IsIconic(Handle)) ShowWindowAsync(Handle, 9); // SW_RESTORE
        int stable = 0, attempts = 0;
        for (int i = 0; i < 12; i++) {
            if (GetWindowThreadProcessId(Handle, IntPtr.Zero) != thread) return false;
            var active = GetForegroundWindow();
            if (active == Handle && !IsIconic(Handle)) {
                if (++stable >= 5) return true;
            } else {
                if (active != IntPtr.Zero && active != original && active != Handle) return false;
                stable = 0;
                if (attempts == 0 || (attempts == 1 && i >= 3)) {
                    if (login != IntPtr.Zero && !StillLogin(login)) return false;
                    SetForegroundWindow(Handle);
                    attempts++;
                }
            }
            System.Threading.Thread.Sleep(100);
        }
        return false;
    }
    private static void TransferFocus(IntPtr from, IntPtr to) {
        if (GetForegroundWindow() != from) return;
        // The sign-in browser owns the foreground input queue. Borrow it only
        // for this handoff, while that same owned window is still active.
        uint caller = GetCurrentThreadId();
        uint foreground = GetWindowThreadProcessId(from, IntPtr.Zero);
        bool attached = caller != foreground && AttachThreadInput(caller, foreground, true);
        try {
            if (GetForegroundWindow() == from) SetForegroundWindow(to);
        } finally {
            if (attached) AttachThreadInput(caller, foreground, false);
        }
    }
    // The Windows shell may delegate to an already-running browser or viewer.
    // Give the process issuing that handoff an active, MIRA-owned window first.
    public IntPtr OpenShellItem(string target) {
        if (Handle == IntPtr.Zero || GetForegroundWindow() != Handle)
            return ShellExecute(Handle, "open", target, null, null, 1);
        using (var relay = new Form()) {
            relay.FormBorderStyle = FormBorderStyle.None;
            relay.ShowInTaskbar = false;
            relay.Width = relay.Height = 1;
            relay.Opacity = 0;
            relay.Show(this);
            TransferFocus(Handle, relay.Handle);
            return ShellExecute(Handle, "open", target, null, null, 1);
        }
    }
    [DllImport("shell32.dll", CharSet=CharSet.Unicode)]
    public static extern IntPtr ShellExecute(IntPtr owner, string verb, string target,
        string arguments, string directory, int show);
}
'@
}

# msrdc is shared by WSLg apps. Match the dedicated distro and product
# in this session, solely for presentation, never as an authority to kill.
function Get-MiraWslWindow {
    param([string]$Distro, [string]$ProductRoot)
    # Encoded picker helpers have no script directory. Use the same registered
    # installation as the launcher, never a guessed path or version pattern.
    try {
        if (!$ProductRoot) { $ProductRoot = (Get-ItemProperty 'HKCU:\Software\LocalAIDesktopRuntime' -ErrorAction Stop).InstallLocation }
        $product = Get-Content -LiteralPath (Join-Path $ProductRoot 'product.json') -Raw -ErrorAction Stop | ConvertFrom-Json
        if (!$Distro) { $Distro = (Get-Content -LiteralPath (Join-Path $ProductRoot 'runtime-config.json') -Raw -ErrorAction Stop | ConvertFrom-Json).distroId }
        if (!$product.name -or !$product.displayVersion -or !$Distro) { return }
    } catch { return }
    $session = (Get-Process -Id $PID).SessionId
    $title = "$($product.name) $($product.displayVersion) ($Distro)"
    $windows = @(foreach ($process in Get-Process -Name msrdc -ErrorAction SilentlyContinue) {
        if ($process.SessionId -ne $session) { continue }
        foreach ($handle in [MiraWindowOwner]::MatchingWindows($process.Id, $title)) {
            [pscustomobject]@{ Id=$process.Id; MainWindowHandle=$handle }
        }
    })
    if ($windows.Count -eq 1) { return $windows[0] }
}
function Get-MiraWindowOwner {
    param([switch]$Unique)
    # A WSLg title can lag behind the first paint. Never borrow another
    # application's foreground handle when the match is absent or ambiguous.
    $window = Get-MiraWslWindow
    for ($i=0; !$window -and $i -lt 4; $i++) {
        Start-Sleep -Milliseconds 100
        $window = Get-MiraWslWindow
    }
    if ($window) { return [MiraWindowOwner]::new($window.MainWindowHandle) }
    return [MiraWindowOwner]::new([IntPtr]::Zero)
}
