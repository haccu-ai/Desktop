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
        @('open-file','open-url','restore-focus','reveal-source') -cnotcontains $miraRequest.kind -or
        $miraRequest.target -isnot [string] -or -not $miraRequest.target -or
        $miraRequest.target.Contains([char]0)) { throw 'Invalid desktop request' }
    if ($miraRequest.kind -ceq 'open-url') {
        $uri = [Uri]$miraRequest.target
        if (-not $uri.IsAbsoluteUri -or @('http','https') -notcontains $uri.Scheme -or $uri.UserInfo) { throw 'Invalid URL' }
    } elseif ($miraRequest.kind -ceq 'restore-focus') {
        if ($miraRequest.target -cne 'focus') { throw 'Invalid focus request' }
    } elseif (-not [IO.Path]::IsPathRooted($miraRequest.target)) { throw 'Invalid file path' }
    $login = $miraRequest.subject
    $guid = '^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\z'
    $status = 'handed-off'
    if ($miraRequest.kind -ceq 'reveal-source') {
        if ($null -ne $miraRequest.subject -or $miraRequest.target -cnotmatch '^\\\\wsl(?:\.localhost|\$)\\[\w.-]+\\[^"\r\n]+\\projects-rag\\blobs\\[a-f0-9]{64}$' -or
            ![IO.File]::Exists($miraRequest.target)) { throw 'Invalid source location' }
        (New-Object -ComObject Shell.Application).ShellExecute((Join-Path $env:windir 'explorer.exe'),('/select,"'+$miraRequest.target+'"'),'','open',1)
    } elseif ($miraRequest.kind -ceq 'restore-focus') {
        if ($null -ne $login -and ($login -isnot [string] -or $login -cnotmatch ('^(done|drop):'+$guid.Substring(1)))) { throw 'Unexpected subject' }
        $owner = Get-MiraWindowOwner -Unique
        if ($login) {
            try { if (!(Restore-LoginBrowser $owner $login)) { $status = 'cancelled' } }
            catch { $status = 'cancelled' }
        } elseif (-not $owner.Reclaim()) { $status = 'cancelled' }
    } else {
        $owner = Get-MiraWindowOwner
        if ($null -eq $login) { $result = $owner.OpenShellItem($miraRequest.target) }
        elseif ($miraRequest.kind -ceq 'open-url' -and $login -is [string] -and $login -cmatch $guid -and $uri.Host -eq 'auth.openai.com' -and $uri.Scheme -eq 'https') {
            $result = $owner.OpenLogin($miraRequest.target,$login)
        } else { throw 'Unexpected subject' }
        if ($result.ToInt64() -le 32) { throw 'Windows could not open the requested item' }
    }
    $reply = @{version=1;operationId=$miraRequest.operationId;status=$status;code=$null}
    [Console]::Out.WriteLine(($reply | ConvertTo-Json -Compress))
} catch {
    $reply = @{version=1;operationId=$miraRequest.operationId;status='error';code='MIRA_DESKTOP_HANDOFF_FAILED'}
    [Console]::Out.WriteLine(($reply | ConvertTo-Json -Compress))
    exit 1
}
