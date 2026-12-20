# Discovery and composition both consult the current user's chosen handler.
# Never send a document to a different MAPI client or a browser mailto handler.
function Get-MiraMailClient {
    $key = 'HKCU:\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\mailto\UserChoice'
    $id = (Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue).ProgId
    if ($id -and $id -notmatch '^[a-zA-Z0-9_.-]+$') { return }
    if ($id -like 'AppX*') {
        $app = (Get-ItemProperty -LiteralPath "Registry::HKEY_CLASSES_ROOT\$id\Application" -ErrorAction SilentlyContinue).AppUserModelID
        if ($app -ne 'Microsoft.OutlookForWindows_8wekyb3d8bbwe!Microsoft.OutlookforWindows') { return }
        $pkg = Get-AppxPackage -Name Microsoft.OutlookForWindows -ErrorAction SilentlyContinue
        if ($pkg.PackageFamilyName -ne 'Microsoft.OutlookForWindows_8wekyb3d8bbwe' -or !$pkg.InstallLocation) { return }
        $exe = Join-Path $pkg.InstallLocation 'olk.exe'
        if ([IO.File]::Exists($exe) -and [type]::GetTypeFromProgID('CDO.Message')) { return $exe }
        return
    }
    $client = $null
    foreach ($root in 'HKCU:','HKLM:') {
        $mail = Get-Item -LiteralPath "$root\Software\Clients\Mail" -ErrorAction SilentlyContinue
        if ($mail -and ($client = $mail.GetValue(''))) { break }
    }
    if ($client -in 'Mozilla Thunderbird','Thunderbird' -and (!$id -or $id -match '^Thunderbird\.?URL(?:\.mailto)?(?:-|$)')) { return 'MAPI' }
    if ($client -ne 'Microsoft Outlook' -or ($id -and $id -notmatch '^Outlook\.URL\.mailto')) { return }
    foreach ($profile in Get-ChildItem 'HKCU:\Software\Microsoft\Office\16.0\Outlook\Profiles' -ErrorAction SilentlyContinue) {
        $accounts = Join-Path $profile.PSPath '9375CFF0413111d3B88A00104B2A6676'
        if (Get-ChildItem $accounts -ErrorAction SilentlyContinue | Where-Object { $_.GetValue('Account Name') }) { return 'MAPI' }
    }
}
