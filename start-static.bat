@echo off
chcp 65001 >nul
setlocal
where pwsh >nul 2>&1
if not errorlevel 1 (
    pwsh -NoLogo -NoProfile -File "%~dp0start-static.ps1" %*
) else (
    powershell.exe -NoLogo -NoProfile -File "%~dp0start-static.ps1" %*
)
if errorlevel 1 (
    echo FileLane static launch failed.
    pause
    exit /b 1
)
