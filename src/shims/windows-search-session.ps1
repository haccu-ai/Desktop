# One private browser window and one page for the search session. Google owns
# all navigation after the initial query, including redirects through consent.
function Invoke-MiraSearchSession($Process,$State,[uri]$Landing) {
 $origin=$Landing.GetLeftPart([UriPartial]::Authority)
 $headers=@{Authorization='Bearer '+$Landing.Fragment.Substring(1)}
 function Post-Search($path,$body) {
  Invoke-RestMethod -UseBasicParsing -Method Post -Uri ($origin+$path) -Headers $headers -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes(($body|ConvertTo-Json -Depth 6 -Compress))) -TimeoutSec 15
 }
 $deadline=[DateTime]::UtcNow.AddSeconds(8)
 do {
  $target=(Invoke-BrowserPipeCommand $State 'Target.getTargets').targetInfos|Where-Object {$_.type -eq 'page'}|Select-Object -First 1
  if($target){break};Start-Sleep -Milliseconds 100
 }while([DateTime]::UtcNow -lt $deadline)
 if(!$target){throw 'MIRA_SEARCH_BROWSER_OPEN_FAILED'}
 $sid=(Invoke-BrowserPipeCommand $State 'Target.attachToTarget' @{targetId=$target.targetId;flatten=$true}).sessionId
 $wid=(Invoke-BrowserPipeCommand $State 'Browser.getWindowForTarget' @{targetId=$target.targetId}).windowId
 function Set-SearchWindow($mode) {
  [void](Invoke-BrowserPipeCommand $State 'Browser.setWindowBounds' @{windowId=$wid;bounds=@{windowState=$mode}})
 }
 $verificationWindow=[IntPtr]::Zero
 Set-SearchWindow 'minimized'
 try {
  while(!$Process.HasExited){
   try { $job=Post-Search '/next' @{} }
   catch [System.Net.WebException] {
    # Closing the local broker ends its idle long poll when MIRA shuts down.
    if($_.Exception.Status -in @('ConnectionClosed','ReceiveFailure','ConnectFailure','KeepAliveFailure')){break}
    throw
   }
   if($job.retire){break};if(!$job.id){continue}
   $headers['X-Mira-Search']=[string]$job.id
   $shown=$false
   try {
    $query=[string]$job.query
    $address='https://www.google.com/search?q='+[Uri]::EscapeDataString($query)
    # A cancelled search can leave a verification page in this tab. Wait
    # for a different document before attributing any challenge to this job.
    $previous=(Invoke-BrowserPipeCommand $State 'Page.getFrameTree' @{} $sid).frameTree.frame.loaderId
    $navigation=Invoke-BrowserPipeCommand $State 'Page.navigate' @{url=$address} $sid
    if($navigation.errorText){throw 'MIRA_SEARCH_BROWSER_NAVIGATION_FAILED'}
    $awaitingDocument=!!$previous
    $expression='('+[string]$miraRequest.captureExpression+')('+($query|ConvertTo-Json -Compress)+','+[int]$job.maxResults+')'
    $unknownSince=$null
    while(!$Process.HasExited){
     Start-Sleep -Milliseconds 450
     [void](Post-Search '/alive' @{})
     if($awaitingDocument){
      $current=(Invoke-BrowserPipeCommand $State 'Page.getFrameTree' @{} $sid).frameTree.frame.loaderId
      if(!$current -or $current -eq $previous){continue}
      $awaitingDocument=$false
     }
     $page=(Invoke-BrowserPipeCommand $State 'Runtime.evaluate' @{expression=$expression;returnByValue=$true} $sid).result.value
     if($null -ne $page.results){[void](Post-Search '/result' $page);break}
     if($page.challenge){
      $unknownSince=$null
      if(!$shown -and (Post-Search '/challenge' @{}).show){
       Set-SearchWindow 'normal'
       $presented=Show-MiraBrowserWindow $Process (Join-Path $ownedRoot 'edge-profile')
       $owner=$presented.Owner
       $verificationWindow=$presented.Window
       [void](Invoke-BrowserPipeCommand $State 'Page.bringToFront' @{} $sid)
       $shown=$true
      }
     }elseif(!$shown){
      if(!$unknownSince){$unknownSince=[DateTime]::UtcNow}
      if(([DateTime]::UtcNow-$unknownSince).TotalSeconds -gt 15){[void](Post-Search '/result' @{unrecognized=$true});break}
     }
    }
   }catch{try{[void](Post-Search '/result' @{closed=$true})}catch{}}
   finally{$headers.Remove('X-Mira-Search');if($shown -and !$Process.HasExited){$owner.ReturnFocusFrom($verificationWindow);Set-SearchWindow 'minimized'}}
  }
 }finally{
  if(!$Process.HasExited){try{[void](Invoke-BrowserPipeCommand $State 'Browser.close')}catch{}}
 }
}
