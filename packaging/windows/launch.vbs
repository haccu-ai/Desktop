Option Explicit

Dim shell, files, base, runtimeRoot, setupScript, launchScript, command
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
base = files.GetParentFolderName(WScript.ScriptFullName)
runtimeRoot = files.BuildPath(base, "runtime")
setupScript = files.BuildPath(base, "Setup-DesktopRuntime.ps1")
launchScript = files.BuildPath(base, "Launch-DesktopRuntime.ps1")

Dim resumeSetup, offlineArgument
resumeSetup = WScript.Arguments.Named.Exists("resume")
offlineArgument = ""
If resumeSetup Then
  If WScript.Arguments.Unnamed.Count > 0 Then runtimeRoot = WScript.Arguments.Unnamed(0)
  If WScript.Arguments.Unnamed.Count > 1 Then offlineArgument = " -OfflineRoot """ & WScript.Arguments.Unnamed(1) & """"
End If

If resumeSetup Then
  If WScript.Arguments.Named.Exists("early") Then
    Dim pending
    On Error Resume Next
    pending = shell.RegRead("HKCU\Software\Microsoft\Windows\CurrentVersion\RunOnce\LocalAIDesktopRuntimeSetup")
    If Err.Number <> 0 Then WScript.Quit
    On Error GoTo 0
    If InStr(1, pending, WScript.ScriptFullName, vbTextCompare) = 0 Then WScript.Quit
  End If
  shell.Environment("PROCESS")("HACCU_SETUP_RESUME") = "1"
  command = "powershell.exe -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File """ & setupScript & """ -InstallationRoot """ & runtimeRoot & """ -LaunchWhenReady" & offlineArgument
ElseIf files.FileExists(files.BuildPath(runtimeRoot, "installation.json")) And Not files.FileExists(files.BuildPath(runtimeRoot, "setup-attempt.json")) Then
  command = "powershell.exe -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File """ & launchScript & """ -InstallationRoot """ & runtimeRoot & """"
Else
  command = "powershell.exe -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File """ & setupScript & """ -InstallationRoot """ & runtimeRoot & """ -LaunchWhenReady"
End If

shell.Run command, 0, False
