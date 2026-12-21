$ErrorActionPreference = 'Stop'
$base = Split-Path -Parent $PSScriptRoot
$ws = New-Object -ComObject WScript.Shell
$desktop = [Environment]::GetFolderPath('Desktop')
$lnkPath = Join-Path $desktop '织站工坊.lnk'
$shortcut = $ws.CreateShortcut($lnkPath)
$shortcut.TargetPath = Join-Path $base '启动织站.bat'
$shortcut.WorkingDirectory = $base
$shortcut.IconLocation = (Join-Path $base 'public\siteforge.ico') + ',0'
$shortcut.Description = 'SiteForge · 织站工坊'
$shortcut.WindowStyle = 1
$shortcut.Save()
Write-Host ('已创建桌面快捷方式：' + $lnkPath)