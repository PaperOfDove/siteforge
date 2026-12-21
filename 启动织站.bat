@echo off
setlocal
cd /d "%~dp0"
title SiteForge 织站工坊
where node >nul 2>nul
if errorlevel 1 goto no_node
chcp 65001 >nul
node server.mjs
set "SF_EXIT=%errorlevel%"
chcp 936 >nul
echo.
if "%SF_EXIT%"=="0" goto clean_exit
echo SiteForge 异常退出（退出码 %SF_EXIT%）。请把上面的错误信息截图反馈。
goto hold

:clean_exit
echo SiteForge 已退出。

:hold
pause
exit /b %SF_EXIT%

:no_node
echo.
echo 未找到 Node.js。请先安装 Node.js 18.17 或更高版本：https://nodejs.org/zh-cn
echo 安装完成后重新双击本文件。
pause
exit /b 1
