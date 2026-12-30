# Pi owns the callback. Only close a verified callback tab in a new
# single-tab window, never send keystrokes or close a pre-existing window.
function Restore-LoginBrowser($owner,$subject) {
    $mode = 0
    $h = $owner.TakeLogin($subject.Substring(5),$subject.StartsWith('done:'),[ref]$mode)
    # Windows may deny activation. Restore only our verified callback while
    # it or HACCU is still in front, never a different foreground application.
    if (!$h.ToInt64() -or !$owner.StillLogin($h)) { return }
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
    $root = [Windows.Automation.AutomationElement]::FromHandle($h)
    function Find-Control($parent,$type) {
        $condition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,$type)
        $parent.FindAll([Windows.Automation.TreeScope]::Descendants,$condition)
    }
    # Chromium may populate the accessibility tree only after the first query.
    for ($attempt = 0; $attempt -lt 10; $attempt++) {
        if (!$owner.StillLogin($h)) { return }
        $documents = @(Find-Control $root ([Windows.Automation.ControlType]::Document))
        if ($documents.Count) { break }
        Start-Sleep -Milliseconds 100
    }
    $docs = @($documents | Where-Object { $_.Current.Name -ceq 'Authentication successful' -and !$_.Current.IsOffscreen })
    if ($docs.Count -ne 1) { return }
    $address = $docs[0].GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value
    if ($address -cnotmatch '^http://(127\.0\.0\.1|localhost):1455/auth/callback\?') { return }
    # Do not reclaim from another window or a tab the user switched to.
    if (!$owner.Reclaim($h)) { return $false }
    if ($mode -eq 2) { $owner.MinimizeLogin($h); return $true }
    if ($mode -ne 1) { return $true }
    $tabs = @(Find-Control $root ([Windows.Automation.ControlType]::TabItem))
    if ($tabs.Count -ne 1 -or $tabs[0].Current.Name -cnotmatch '^Authentication successful( - Memory usage - [0-9]+([.,][0-9]+)? [MG]B)?\z') { return $true }
    foreach ($button in (Find-Control $tabs[0] ([Windows.Automation.ControlType]::Button))) {
        if ($button.Current.Name -cin 'Close tab','Close' -and $owner.StillLogin($h)) {
            $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
            return $true
        }
    }
    return $true
}
