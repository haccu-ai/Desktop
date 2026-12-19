# Fixed Edge CLI worker, run in the existing native Windows Job Object.
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$utf8=[Text.UTF8Encoding]::new($false,$true)
$root=[IO.Path]::GetFullPath([string]$miraRequest.hostRoot).TrimEnd('\')
Import-Module (Join-Path $root 'DesktopWslRuntime.psm1') -Force
$browser=Get-DesktopRuntimeEdgePath
if(-not $browser){throw 'MIRA_BROWSER_UNAVAILABLE'}
$ownedRoot=[IO.Path]::GetFullPath([string]$miraRequest.dataRoot).TrimEnd('\')
if($ownedRoot -notmatch '^[A-Za-z]:\\[^:\x00]+$'){throw 'MIRA_SEARCH_BROWSER_PATH_UNSAFE'}
$ownedItem=Get-Item -LiteralPath $ownedRoot
if(-not $ownedItem.PSIsContainer -or ($ownedItem.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'MIRA_SEARCH_BROWSER_PATH_UNSAFE'}
$base=Join-Path $ownedRoot 'web-browser'
function Assert-BrowserPath([string]$Value) {
 $full=[IO.Path]::GetFullPath($Value)
 if($full -notmatch '^[A-Za-z]:\\[^:\x00]*$' -or -not $full.StartsWith($base+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'MIRA_SEARCH_BROWSER_PATH_UNSAFE'}
 return $full
}
$browserProfile=Assert-BrowserPath ([string]$miraRequest.profile)
$output=Assert-BrowserPath ([string]$miraRequest.output)
$ready=Assert-BrowserPath ([string]$miraRequest.ready)
$url=[uri]([string]$miraRequest.url)
if($miraRequest.session){
 if($url.Scheme -ne 'http' -or $url.Host -ne '127.0.0.1' -or $url.AbsolutePath -ne '/mira-system-search' -or $url.Fragment -notmatch '^#[a-f0-9]{64}$'){throw 'MIRA_SEARCH_BROWSER_INPUT_INVALID'}
}
elseif($miraRequest.login){
 if($url.AbsoluteUri -ne 'https://accounts.google.com/' -or !$miraRequest.visible){throw 'MIRA_SEARCH_BROWSER_INPUT_INVALID'}
}
elseif($url.Scheme -ne 'https' -or $url.Host -ne 'www.google.com' -or $miraRequest.visible -isnot [bool]){throw 'MIRA_SEARCH_BROWSER_INPUT_INVALID'}
Protect-DesktopRuntimePrivateDirectory $base
Protect-DesktopRuntimePrivateDirectory (Split-Path -Parent $browserProfile)
Protect-DesktopRuntimePrivateDirectory $browserProfile
Protect-DesktopRuntimePrivateDirectory (Split-Path -Parent $output)
$browserArguments=@(('--user-data-dir='+$browserProfile),'--no-first-run','--no-default-browser-check','--disable-background-mode','--disable-session-crashed-bubble')
$pipe=$null
if($miraRequest.login){$browserArguments+=@('--force-renderer-accessibility','--new-window',$url.AbsoluteUri)}
elseif($miraRequest.visible){
 $pipe=New-BrowserControlPipe
 $browserArguments+=@('--remote-debugging-pipe',('--remote-debugging-io-pipes='+$pipe.To.GetClientHandleAsString()+','+$pipe.From.GetClientHandleAsString()),$(if($miraRequest.session){'--app=about:blank'}else{'--app='+$url.AbsoluteUri}))
}
else{$browserArguments+=@('--headless=new','--dump-dom','--timeout=15000','--virtual-time-budget=2500',$url.AbsoluteUri)}
if($miraRequest.session){$browserArguments+='--start-minimized'}
$start=[Diagnostics.ProcessStartInfo]::new()
$start.FileName=$browser
$start.Arguments=ConvertTo-DesktopRuntimeArgumentString $browserArguments
$start.StandardOutputEncoding=$utf8
$start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardOutput=$true
$p=[Diagnostics.Process]::new();$p.StartInfo=$start
function Write-NewText([string]$Path,[string]$Text) {
 $stream=[IO.FileStream]::new($Path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read)
 try{$bytes=$utf8.GetBytes($Text);$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
}
$chars=[char[]]::new(8192);$text=[Text.StringBuilder]::new();$size=0
try{
 if(-not $p.Start()){throw 'MIRA_SEARCH_BROWSER_OPEN_FAILED'}
 if($pipe){$pipe.To.DisposeLocalCopyOfClientHandle();$pipe.From.DisposeLocalCopyOfClientHandle()}
 if($miraRequest.session){
  Invoke-MiraSearchSession $p $pipe $url
 } elseif($miraRequest.login){
  $presented=Show-MiraBrowserWindow $p (Join-Path $ownedRoot 'edge-profile')
  $owner=$presented.Owner
  $loginWindow=$presented.Window
  if($loginWindow -ne [IntPtr]::Zero){
   Add-Type -AssemblyName UIAutomationClient
   $rootElement=[System.Windows.Automation.AutomationElement]::FromHandle($loginWindow)
   $document=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Document)
   while(!$p.WaitForExit(600)){
    try {
     $page=$rootElement.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$document)
     if(!$page){continue}
     $address=$page.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
     $uri=$null
     if([Uri]::TryCreate($address,[UriKind]::Absolute,[ref]$uri) -and $uri.GetLeftPart([UriPartial]::Authority) -ceq $miraRequest.accountOrigin -and $uri.AbsolutePath -cmatch '^/(u/[0-9]+/?)?$'){
      $owner.ReturnFocusFrom($loginWindow)
      $rootElement.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern).Close()
      break
     }
    }catch [System.InvalidOperationException] {}
   }
  }
 } elseif($miraRequest.visible){
  $complete=Read-VerifiedBrowserPage $p $pipe ([string]$miraRequest.captureExpression)
  Write-NewText $output $complete
 }
 else{Write-NewText $ready "spawned`n"}
 while(($n=$p.StandardOutput.Read($chars,0,$chars.Length)) -gt 0){
  $part=[string]::new($chars,0,$n);$size+=$n
  # Bound allocation while accumulating UTF16, then encode the entire scalar
  # sequence once so a surrogate pair may safely span StreamReader reads.
  if($size -gt 5MB){throw 'MIRA_WEB_SEARCH_RESPONSE_TOO_LARGE'}
  [void]$text.Append($part)
 }
 $p.WaitForExit()
 if($p.ExitCode -ne 0){throw 'MIRA_SEARCH_BROWSER_RENDER_FAILED'}
 if(-not $miraRequest.visible){
  $complete=$text.ToString()
  if($utf8.GetByteCount($complete) -gt 5MB){throw 'MIRA_WEB_SEARCH_RESPONSE_TOO_LARGE'}
  Write-NewText $output $complete
 }
}finally{if($pipe){$pipe.Reader.Dispose();$pipe.To.Dispose();$pipe.From.Dispose()};$p.Dispose()}
[Console]::Out.Write('browser-complete')
