# Edge's inherited native protocol pipes; no TCP endpoint or discovery API.
function New-BrowserControlPipe {
 $to=[IO.Pipes.AnonymousPipeServerStream]::new([IO.Pipes.PipeDirection]::Out,[IO.HandleInheritability]::Inheritable)
 $from=[IO.Pipes.AnonymousPipeServerStream]::new([IO.Pipes.PipeDirection]::In,[IO.HandleInheritability]::Inheritable)
 return @{To=$to;From=$from;Reader=[IO.StreamReader]::new($from,[Text.UTF8Encoding]::new($false,$true),$false,8192,$true);Buffer='';Id=0}
}
function Invoke-BrowserPipeCommand($State,[string]$Method,$Parameters=@{},[string]$SessionId='') {
 $State.Id++;$id=$State.Id;$message=@{id=$id;method=$Method;params=$Parameters}
 if($SessionId){$message.sessionId=$SessionId}
 $bytes=$utf8.GetBytes(($message|ConvertTo-Json -Depth 8 -Compress)+[char]0);$State.To.Write($bytes,0,$bytes.Length);$State.To.Flush()
 $chars=[char[]]::new(8192);$deadline=[DateTime]::UtcNow.AddSeconds(3)
 while([DateTime]::UtcNow -lt $deadline){
  $end=$State.Buffer.IndexOf([char]0)
  if($end -lt 0){
   $read=$State.Reader.ReadAsync($chars,0,$chars.Length)
   $remaining=[Math]::Max(1,[int]($deadline-[DateTime]::UtcNow).TotalMilliseconds)
   if(-not $read.Wait($remaining)){throw 'MIRA_BROWSER_CONTROL_TIMEOUT'}
   if($read.Result -eq 0){throw 'MIRA_SEARCH_VERIFICATION_CLOSED'}
   $State.Buffer+=[string]::new($chars,0,$read.Result)
   if($State.Buffer.Length -gt 32MB){throw 'MIRA_WEB_SEARCH_RESPONSE_TOO_LARGE'}
   continue
  }
  $reply=ConvertFrom-Json $State.Buffer.Substring(0,$end);$State.Buffer=$State.Buffer.Substring($end+1)
  if($reply.id -ne $id){continue}
  if($reply.error){
   if($reply.error.message -match 'Cannot find context|Execution context was destroyed|Inspected target navigated'){return $null}
   throw 'MIRA_BROWSER_CONTROL_FAILED'
  }
  return $reply.result
 }
 throw 'MIRA_BROWSER_CONTROL_TIMEOUT'
}
function Read-VerifiedBrowserPage($Process,$State,[string]$Expression) {
 $deadline=[DateTime]::UtcNow.AddSeconds(5);$target=$null
 while(-not $Process.HasExited -and [DateTime]::UtcNow -lt $deadline){
  $targets=(Invoke-BrowserPipeCommand $State 'Target.getTargets').targetInfos
  if(@($targets).Count -gt 256){throw 'MIRA_BROWSER_CONTROL_INVALID'}
  $target=@($targets|Where-Object {$_.type -eq 'page'})|Select-Object -First 1
  if($target){break};Start-Sleep -Milliseconds 300
 }
 if(-not $target){throw 'MIRA_SEARCH_VERIFICATION_CLOSED'}
 $session=(Invoke-BrowserPipeCommand $State 'Target.attachToTarget' @{targetId=$target.targetId;flatten=$true}).sessionId
 if(-not $session -or $session.Length -gt 256){throw 'MIRA_BROWSER_CONTROL_INVALID'}
 $presented=Show-MiraBrowserWindow $Process (Join-Path $ownedRoot 'edge-profile')
 $owner=$presented.Owner
 $window=$presented.Window
 [void](Invoke-BrowserPipeCommand $State 'Page.bringToFront' @{} $session)
 Write-NewText $ready "spawned`n"
 while(-not $Process.HasExited){
  $result=Invoke-BrowserPipeCommand $State 'Runtime.evaluate' @{expression=$Expression;returnByValue=$true} $session
  $html=$result.result.value
  if($html -is [string]){
   if($utf8.GetByteCount($html) -gt 5MB){throw 'MIRA_WEB_SEARCH_RESPONSE_TOO_LARGE'}
   $owner.ReturnFocusFrom($window)
   try{[void](Invoke-BrowserPipeCommand $State 'Browser.close')}catch{if($_.Exception.Message -ne 'MIRA_SEARCH_VERIFICATION_CLOSED'){throw}}
   if(-not $Process.WaitForExit(5000)){throw 'MIRA_BROWSER_CONTROL_CLOSE_FAILED'}
   return $html
  }
  Start-Sleep -Milliseconds 300
 }
 throw 'MIRA_SEARCH_VERIFICATION_CLOSED'
}
