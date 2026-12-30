@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
powershell.exe -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0release.ps1" %*
set RESULT=%ERRORLEVEL%
if %RESULT% equ 0 (
    echo.
    echo Release command completed successfully.
) else (
    echo.
    echo Release was NOT verified. Review the error above. No force push is used.
)
echo.
pause
exit /b %RESULT%
