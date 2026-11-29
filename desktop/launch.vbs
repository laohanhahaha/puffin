Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
electronExe = dir & "\node_modules\electron\dist\electron.exe"
If fso.FileExists(electronExe) Then
  shell.Run """" & electronExe & """ """ & dir & """", 0, False
Else
  MsgBox "Electron runtime not found. Please run 'npm --prefix desktop install' from the repository root first.", 16, "Puffin Desktop"
End If
