# Fixed UTF-8 JSON decoder supplies $miraRequest; no request text becomes code.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
try {
    $keys = ($miraRequest.PSObject.Properties.Name | Sort-Object) -join ','
    if ($keys -cne 'kind,operationId,subject,target,version' -or
        $miraRequest.version -isnot [int] -or $miraRequest.version -ne 1 -or
        $miraRequest.operationId -isnot [string] -or
        $miraRequest.operationId -cnotmatch '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' -or
        @('open-file','open-url','mail','restore-focus','reveal-source') -cnotcontains $miraRequest.kind -or
        $miraRequest.target -isnot [string] -or -not $miraRequest.target -or
        $miraRequest.target.Contains([char]0)) { throw 'Invalid desktop request' }
    if ($miraRequest.kind -ceq 'open-url') {
        $uri = [Uri]$miraRequest.target
        if (-not $uri.IsAbsoluteUri -or @('http','https') -notcontains $uri.Scheme -or $uri.UserInfo) { throw 'Invalid URL' }
    } elseif ($miraRequest.kind -ceq 'restore-focus') {
        if ($miraRequest.target -cne 'focus') { throw 'Invalid focus request' }
    } elseif (-not [IO.Path]::IsPathRooted($miraRequest.target)) { throw 'Invalid file path' }
    $status = 'handed-off'
    if ($miraRequest.kind -ceq 'mail') {
        if ($miraRequest.subject -isnot [string] -or $miraRequest.subject.Length -gt 1000 -or $miraRequest.subject -match '[\x00\r\n]') { throw 'Invalid subject' }
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class MiraDesktopMail {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public class Message {
    public uint reserved; public string subject; public string note;
    public string messageType; public string dateReceived; public string conversationId;
    public uint flags; public IntPtr originator; public uint recipientCount;
    public IntPtr recipients; public uint fileCount; public IntPtr files;
  }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public class FileDesc {
    public uint reserved; public uint flags; public uint position=0xFFFFFFFF;
    public string pathName; public string fileName; public IntPtr fileType;
  }
  [DllImport("MAPI32.DLL", CharSet=CharSet.Unicode, ExactSpelling=true)]
  static extern uint MAPISendMailW(IntPtr session, IntPtr ui, Message message, uint flags, uint reserved);
  public static uint Open(string subject, string path) {
    var file=new FileDesc {pathName=path,fileName=System.IO.Path.GetFileName(path)};
    var pointer=Marshal.AllocHGlobal(Marshal.SizeOf(file));
    bool populated=false;
    try {
      Marshal.StructureToPtr(file,pointer,false); populated=true;
      var message=new Message {subject=subject,note="Attached export",fileCount=1,files=pointer};
      return MAPISendMailW(IntPtr.Zero,IntPtr.Zero,message,9,0);
    } finally {
      if(populated) Marshal.DestroyStructure(pointer,typeof(FileDesc));
      Marshal.FreeHGlobal(pointer);
    }
  }
}
'@
        $result = [MiraDesktopMail]::Open($miraRequest.subject,$miraRequest.target)
        if ($result -eq 1) { $status = 'cancelled' }
        elseif ($result -ne 0) { throw 'Default email client failed' }
    } elseif ($miraRequest.kind -ceq 'reveal-source') {
        if ($null -ne $miraRequest.subject -or $miraRequest.target -cnotmatch '^\\\\wsl(?:\.localhost|\$)\\[\w.-]+\\[^"\r\n]+\\projects-rag\\blobs\\[a-f0-9]{64}$' -or
            ![IO.File]::Exists($miraRequest.target)) { throw 'Invalid source location' }
        (New-Object -ComObject Shell.Application).ShellExecute((Join-Path $env:windir 'explorer.exe'),('/select,"'+$miraRequest.target+'"'),'','open',1)
    } elseif ($miraRequest.kind -ceq 'restore-focus') {
        if ($null -ne $miraRequest.subject) { throw 'Unexpected subject' }
        $owner = Get-MiraWindowOwner -Unique
        if (-not $owner.Reclaim()) { $status = 'cancelled' }
    } else {
        if ($null -ne $miraRequest.subject) { throw 'Unexpected subject' }
        $owner = Get-MiraWindowOwner
        $result = $owner.OpenShellItem($miraRequest.target)
        if ($result.ToInt64() -le 32) { throw 'Windows could not open the requested item' }
    }
    $reply = @{version=1;operationId=$miraRequest.operationId;status=$status;code=$null}
    [Console]::Out.WriteLine(($reply | ConvertTo-Json -Compress))
} catch {
    $reply = @{version=1;operationId=$miraRequest.operationId;status='error';code='MIRA_DESKTOP_HANDOFF_FAILED'}
    [Console]::Out.WriteLine(($reply | ConvertTo-Json -Compress))
    exit 1
}
