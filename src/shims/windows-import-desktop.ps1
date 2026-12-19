# Fixed UTF-8 JSON decoder supplies $miraRequest; no request text becomes code.
# The chat import's own desktop requests on Windows (A24, A25, D19, D22): the Downloads
# known folder, opening it, the browsers installed, and opening one address in one of them.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
function Get-MiraAppPath([string]$exe) {
    foreach ($hive in 'HKLM:', 'HKCU:') {
        $item = Get-ItemProperty -LiteralPath "$hive\Software\Microsoft\Windows\CurrentVersion\App Paths\$exe" -ErrorAction SilentlyContinue
        if ($item -and $item.'(default)' -and (Test-Path -LiteralPath $item.'(default)' -PathType Leaf)) { return $item.'(default)' }
    }
    return $null
}
# Real (not reparse-point) sub-folder paths of a real folder, reading at most $limit entries; a failure is none.
function Get-MiraPlainDirs([string]$path, [int]$limit) {
    $found = @()
    try {
        $attributes = [IO.File]::GetAttributes($path)
        if ((($attributes -band [IO.FileAttributes]::Directory) -eq 0) -or (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) { return @() }
        $seen = 0
        foreach ($entry in [IO.Directory]::EnumerateDirectories($path)) {
            if (++$seen -gt $limit) { break }
            if (([IO.File]::GetAttributes($entry) -band [IO.FileAttributes]::ReparsePoint) -eq 0) { $found += $entry }
        }
    } catch { return @() }
    return $found
}
# Of the installed browsers, the first (Chrome preferred) with Claude's official extension manifest file in a
# Default or Profile N folder. Only that file's existence is asked; nothing in any profile is read.
function Get-MiraClaudeExtensionBrowser($browsers) {
    $id = 'fcoeoabgfenejglbffodgkkbkcdhcgfn'
    $roots = [ordered]@{ chrome = 'Google\Chrome\User Data'; edge = 'Microsoft\Edge\User Data' }
    foreach ($name in $roots.Keys) {
        if (($browsers -cnotcontains $name) -or -not $env:LOCALAPPDATA) { continue }
        $root = Join-Path $env:LOCALAPPDATA $roots[$name]
        foreach ($profile in @(Get-MiraPlainDirs $root 256)) {
            if ([IO.Path]::GetFileName($profile) -cnotmatch '^(Default|Profile [1-9][0-9]?)$') { continue }
            $extensions = Join-Path $profile 'Extensions'
            try { if ([IO.File]::GetAttributes($extensions) -band [IO.FileAttributes]::ReparsePoint) { continue } } catch { continue }
            foreach ($version in @(Get-MiraPlainDirs (Join-Path $extensions $id) 8)) {
                try { $attributes = [IO.File]::GetAttributes((Join-Path $version 'manifest.json')) } catch { continue }
                if ((($attributes -band [IO.FileAttributes]::Directory) -eq 0) -and (($attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0)) { return $name }
            }
        }
    }
    return $null
}
try {
    $keys = ($miraRequest.PSObject.Properties.Name | Sort-Object) -join ','
    if ($keys -cne 'browser,kind,operationId,target,version' -or
        $miraRequest.version -isnot [int] -or $miraRequest.version -ne 1 -or
        $miraRequest.operationId -isnot [string] -or
        $miraRequest.operationId -cnotmatch '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' -or
        @('downloads-folder', 'open-downloads', 'find-browsers', 'open-in-browser') -cnotcontains $miraRequest.kind) { throw 'Invalid import desktop request' }
    $reply = @{ version = 1; operationId = $miraRequest.operationId; status = 'done'; code = $null }
    $downloads = (New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path
    if (-not $downloads -or -not [IO.Path]::IsPathRooted($downloads)) { throw 'No Downloads folder' }
    switch ($miraRequest.kind) {
        'downloads-folder' { $reply.path = $downloads }
        'open-downloads' { Start-Process -FilePath "$env:WINDIR\explorer.exe" -ArgumentList ('"' + $downloads + '"') }
        'find-browsers' {
            $found = @()
            if (Get-MiraAppPath 'chrome.exe') { $found += 'chrome' }
            if (Get-MiraAppPath 'msedge.exe') { $found += 'edge' }
            $reply.browsers = $found
            if ($miraRequest.target -ceq 'claude-extension') { $reply.extensionBrowser = Get-MiraClaudeExtensionBrowser $found }
        }
        'open-in-browser' {
            $uri = [Uri]$miraRequest.target
            if (-not $uri.IsAbsoluteUri -or $uri.Scheme -cne 'https' -or $uri.UserInfo) { throw 'Invalid URL' }
            if ($miraRequest.browser -ceq 'edge') { Start-Process -FilePath ('microsoft-edge:' + $uri.AbsoluteUri) }
            elseif ($miraRequest.browser -ceq 'chrome') {
                $chrome = Get-MiraAppPath 'chrome.exe'
                if (-not $chrome) { throw 'Chrome is not installed' }
                Start-Process -FilePath $chrome -ArgumentList ('"' + $uri.AbsoluteUri + '"')
            } else { throw 'Invalid browser' }
        }
    }
    [Console]::Out.WriteLine(($reply | ConvertTo-Json -Compress))
} catch {
    $reply = @{ version = 1; operationId = $miraRequest.operationId; status = 'error'; code = 'MIRA_DESKTOP_HANDOFF_FAILED' }
    [Console]::Out.WriteLine(($reply | ConvertTo-Json -Compress))
    exit 1
}
