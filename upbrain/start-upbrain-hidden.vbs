Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
Set sh = CreateObject("WScript.Shell")
sh.Run "node """ & dir & "\bin\upbrain.mjs"" serve --port 17800 --host 127.0.0.1", 0, False
