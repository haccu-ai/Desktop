# Invoked only after the fixed UTF-8 JSON decoder defines $miraRequest.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$miraDialog = $null
# File, folder, model, import and save dialogs use the same native owner.
# Windows owns the modal ordering; never make a picker globally topmost.
function Show-MiraPicker($dialog) {
    $owner = Get-MiraWindowOwner
    return $dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK
}
# Unsupported user selections are cancellations, not failures of the native bridge.
function Test-MiraInputPath([string]$item) {
    return ($item.Length -le 4096 -and $item -match '^[A-Za-z]:[\\/]')
}
try {
    $miraKeys = ($miraRequest.PSObject.Properties.Name | Sort-Object) -join ','
    $saveNotice = $miraKeys -ceq 'fileName,kind,operationId,title,version' -and
        $miraRequest.kind -ceq 'save' -and $miraRequest.title -is [string] -and
        $miraRequest.title -cmatch '^[ -~]{1,120}$'
    if ((-not $saveNotice -and $miraKeys -cne 'fileName,kind,operationId,version') -or
        $miraRequest.version -isnot [int] -or $miraRequest.version -ne 1 -or
        $miraRequest.operationId -isnot [string] -or
        $miraRequest.operationId -cnotmatch '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' -or
        @('directory','save','open-model','open-file','open-files') -cnotcontains $miraRequest.kind) { throw 'Invalid dialog request' }
    Add-Type -AssemblyName System.Windows.Forms
    if ($miraRequest.kind -ceq 'open-file' -or $miraRequest.kind -ceq 'open-files') {
        if ($null -ne $miraRequest.fileName) { throw 'Unexpected filename' }
        $miraDialog = New-Object System.Windows.Forms.OpenFileDialog
        $miraDialog.Filter = 'All files (*.*)|*.*'
        $miraDialog.CheckFileExists = $true
        $miraDialog.Multiselect = $miraRequest.kind -ceq 'open-files'
        $miraSelected = Show-MiraPicker $miraDialog
        $miraPaths = @()
        if ($miraSelected) {
            $miraPaths = @($miraDialog.FileNames)
            if ($miraPaths.Count -lt 1) { throw 'Invalid selection' }
            foreach ($miraItem in $miraPaths) {
                if ($miraPaths.Count -gt 100 -or -not (Test-MiraInputPath $miraItem)) {
                    $miraSelected = $false
                    $miraPaths = @()
                    break
                }
                if ([string]::IsNullOrEmpty($miraItem) -or -not [IO.Path]::IsPathRooted($miraItem)) { throw 'Invalid selection' }
            }
        }
        $miraReply = @{version=1;operationId=$miraRequest.operationId;status=$(if($miraSelected){'selected'}else{'cancelled'});paths=$miraPaths;code=$null}
        [Console]::Out.WriteLine(($miraReply | ConvertTo-Json -Compress))
        return
    }
    if ($miraRequest.kind -ceq 'directory') {
        if ($null -ne $miraRequest.fileName) { throw 'Unexpected filename' }
        $miraDialog = New-Object System.Windows.Forms.FolderBrowserDialog
        $miraDialog.Description = 'Choose a location'
    } elseif ($miraRequest.kind -ceq 'open-model') {
        if ($null -ne $miraRequest.fileName) { throw 'Unexpected filename' }
        $miraDialog = New-Object System.Windows.Forms.OpenFileDialog
        $miraDialog.Title = 'Choose a GGUF model'
        $miraDialog.Filter = 'GGUF models (*.gguf)|*.gguf'
        $miraDialog.CheckFileExists = $true
        $miraDialog.Multiselect = $false
    } else {
        if ($miraRequest.fileName -isnot [string] -or
            $miraRequest.fileName.Length -lt 1 -or $miraRequest.fileName.Length -gt 255 -or
            $miraRequest.fileName -match '[\x00-\x1f/\\<>:"|?*]' -or
            $miraRequest.fileName -in @('.','..')) { throw 'Invalid filename' }
        $miraDialog = New-Object System.Windows.Forms.SaveFileDialog
        if ($saveNotice) { $miraDialog.Title = $miraRequest.title }
        $miraDialog.FileName = $miraRequest.fileName
        $miraExt = [IO.Path]::GetExtension($miraRequest.fileName).TrimStart('.')
        $miraDialog.Filter = 'All files (*.*)|*.*'
        if ($miraExt -cmatch '^[a-zA-Z0-9]{1,16}$') {
            $miraDialog.Filter = $miraExt.ToUpperInvariant()+' (*.'+$miraExt+')|*.'+$miraExt+'|All files (*.*)|*.*'
            $miraDialog.DefaultExt = $miraExt
        }
        $miraDialog.AddExtension = $true
        $miraDialog.OverwritePrompt = $true
    }
    $miraSelected = Show-MiraPicker $miraDialog
    $miraPath = $null
    if ($miraSelected) {
        if ($miraRequest.kind -ceq 'directory') { $miraPath = $miraDialog.SelectedPath }
        else { $miraPath = $miraDialog.FileName }
        if ($miraRequest.kind -ceq 'directory' -and -not (Test-MiraInputPath $miraPath)) {
            $miraSelected = $false
            $miraPath = $null
        } elseif ([string]::IsNullOrEmpty($miraPath) -or -not [IO.Path]::IsPathRooted($miraPath)) { throw 'Invalid selection' }
    }
    $miraReply = @{version=1;operationId=$miraRequest.operationId;status=$(if($miraSelected){'selected'}else{'cancelled'});path=$miraPath;code=$null}
    [Console]::Out.WriteLine(($miraReply | ConvertTo-Json -Compress))
} catch {
    $miraReply = @{version=1;operationId=$miraRequest.operationId;status='error';path=$null;code='MIRA_NATIVE_DIALOG_FAILED'}
    [Console]::Out.WriteLine(($miraReply | ConvertTo-Json -Compress))
    exit 1
} finally {
    if ($null -ne $miraDialog) { $miraDialog.Dispose() }
}
