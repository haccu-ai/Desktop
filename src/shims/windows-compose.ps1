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
        $miraRequest.kind -cne 'mail' -or
        $miraRequest.target -isnot [string] -or -not $miraRequest.target -or
        $miraRequest.target.Contains([char]0)) { throw 'Invalid desktop request' }
    if (-not [IO.Path]::IsPathRooted($miraRequest.target)) { throw 'Invalid file path' }
    $status = 'handed-off'
    if ($miraRequest.subject -isnot [string] -or $miraRequest.subject.Length -gt 1000 -or $miraRequest.subject -match '[\x00\r\n]') { throw 'Invalid subject' }
    $client = Get-MiraMailClient
    if (!$client) { throw 'No default mail client for attachments' }
    if ($client -ne 'MAPI') {
        # New Outlook has no Simple MAPI composer. Let Windows encode an
        # unsent MIME draft. No recipient, transport or shell association.
        $file = $miraRequest.target
        if ($file -notmatch '\\doc-[a-zA-Z0-9]{6}\\[^"\\:]+$' -or ![IO.File]::Exists($file)) { throw 'Invalid attachment' }
        # One file per expiring share-cache directory, also during uninstall.
        $parent = [IO.Directory]::GetParent($file)
        if ($parent.Parent.Name -cne 'share-cache' -or
            (($parent.Attributes -bor $parent.Parent.Attributes) -band [IO.FileAttributes]::ReparsePoint)) { throw 'Invalid cache' }
        $leaf = 'doc-' + [Guid]::NewGuid().ToString('N').Substring(0,6)
        $dir = New-Item -ItemType Directory -Path (Join-Path $parent.Parent.FullName $leaf) -ErrorAction Stop
        $draft = Join-Path $dir.FullName 'Draft.eml'
        $message = New-Object -ComObject CDO.Message
        $message.BodyPart.Charset = 'utf-8'
        $message.Subject = $miraRequest.subject
        $message.TextBody = ' '
        $message.Fields.Item('urn:schemas:mailheader:x-unsent').Value = '1'
        $message.Fields.Update()
        $attachment = $message.AddAttachment($file)
        $attachment.Charset = 'utf-8'
        $attachment.ContentTransferEncoding = 'base64'
        $stream = $message.GetStream()
        try { $stream.SaveToFile($draft,1) } finally { $stream.Close() }
        Start-Process -FilePath $client -ArgumentList ('"'+$draft+'"')
    } else {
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
    }
    $reply = @{version=1;operationId=$miraRequest.operationId;status=$status;code=$null}
    [Console]::Out.WriteLine(($reply | ConvertTo-Json -Compress))
} catch {
    $reply = @{version=1;operationId=$miraRequest.operationId;status='error';code='MIRA_DESKTOP_HANDOFF_FAILED'}
    [Console]::Out.WriteLine(($reply | ConvertTo-Json -Compress))
    exit 1
}
