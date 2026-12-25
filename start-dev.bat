@echo off
chcp 65001 >nul
title FileLane 开发服务一键启动器

where pwsh >nul 2>&1
if not errorlevel 1 (
  pwsh -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-dev.ps1" %*
) else (
  powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-dev.ps1" %*
)

set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
  echo.
  echo [错误] 启动脚本异常退出（退出码：%EXIT_CODE%），窗口已保持打开。
  pause
)
exit /b %EXIT_CODE%
