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
    [DllImport("user32.dll", EntryPoint="SetWindowLongPtrW", SetLastError=true)]
    private static extern IntPtr SetWindowOwner(IntPtr child, int index, IntPtr owner);
    [DllImport("user32.dll")]
    private static extern IntPtr GetWindow(IntPtr window, uint command);
    private void OwnWindow(IntPtr child) {
        if (child == IntPtr.Zero || Handle == IntPtr.Zero || child == Handle)
            throw new InvalidOperationException("MIRA verification window unavailable");
        SetWindowOwner(child, -8, Handle); // GWLP_HWNDPARENT on a top-level window sets its owner.
        if (GetWindow(child, 4) != Handle) // GW_OWNER
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    }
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
    public static IntPtr[] MatchingWindows(uint processId, string pattern) {
        var found = new System.Collections.Generic.List<IntPtr>();
        var title = new System.Text.StringBuilder(512);
        if (!EnumWindows(delegate(IntPtr hwnd, IntPtr unused) {
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (pid == processId && IsWindowVisible(hwnd) &&
                GetWindowText(hwnd, title, title.Capacity) > 0 &&
                System.Text.RegularExpressions.Regex.IsMatch(title.ToString(), pattern))
                found.Add(hwnd);
            return true;
        }, IntPtr.Zero)) throw new InvalidOperationException("Window enumeration failed");
        return found.ToArray();
    }
    public void PresentWindow(IntPtr child) {
        OwnWindow(child);
        TransferFocus(Handle, child);
        if (GetForegroundWindow() == Handle)
            throw new InvalidOperationException("MIRA browser window did not receive foreground focus");
    }
    public void ReturnFocusFrom(IntPtr child) {
        if (Handle == IntPtr.Zero || child == IntPtr.Zero ||
            GetWindow(child, 4) != Handle) return;
        TransferFocus(child, Handle);
    }
    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")]
    private static extern bool ShowWindowAsync(IntPtr window, int command);
    // The external browser is not ours. Request activation only for the app
    // and let Windows decide; never attach input queues for this handoff.
    public bool Reclaim() {
        if (Handle == IntPtr.Zero) return false;
        var thread = GetWindowThreadProcessId(Handle, IntPtr.Zero);
        var original = GetForegroundWindow();
        if (thread == 0) return false;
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
    param([string]$Distro = 'local-llm-desktop-runtime')
    $session = (Get-Process -Id $PID).SessionId
    $title = '^HACCU Desktop v[0-9.]+[a-z]? \(' + [regex]::Escape($Distro) + '\)$'
    $windows = @(foreach ($process in Get-Process -Name msrdc -ErrorAction SilentlyContinue) {
        if ($process.SessionId -ne $session) { continue }
        foreach ($handle in [MiraWindowOwner]::MatchingWindows($process.Id, $title)) {
            [pscustomobject]@{ Id=$process.Id; MainWindowHandle=$handle }
        }
    })
    if ($windows.Count -eq 1) { return $windows[0] }
}
function Get-MiraWindowOwner {
    param([string]$ProfileDirectory, [switch]$Unique)
    $window = Get-MiraWslWindow
    if ($window) { return [MiraWindowOwner]::new($window.MainWindowHandle) }
    return [MiraWindowOwner]::new([IntPtr]::Zero)
}

# All visible private browser windows are presented here once Edge has an HWND.
function Show-MiraBrowserWindow {
    param([Diagnostics.Process]$Process, [string]$ProfileDirectory)
    $deadline = [DateTime]::UtcNow.AddSeconds(6)
    do {
        $Process.Refresh()
        $window = $Process.MainWindowHandle
        if ($window -ne [IntPtr]::Zero) { break }
        Start-Sleep -Milliseconds 75
    } while (-not $Process.HasExited -and [DateTime]::UtcNow -lt $deadline)
    $owner = Get-MiraWindowOwner -ProfileDirectory $ProfileDirectory
    $owner.PresentWindow($window)
    return [pscustomobject]@{ Owner=$owner; Window=$window }
}
