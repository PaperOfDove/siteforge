@echo off
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\create-shortcut.ps1"
if errorlevel 1 goto failed
echo.
echo 已创建桌面快捷方式「织站工坊」。
pause
exit /b 0

:failed
echo.
echo 创建快捷方式失败。可以手动把「启动织站.bat」发送到桌面快捷方式。
pause
exit /b 1
