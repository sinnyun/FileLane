@echo off
setlocal
pushd "%~dp0" || exit /b 1
if not "%~1"=="" goto args
echo FileLane file interaction tests - only synthetic temporary files.
echo 1. Show all test scopes (no build)
echo 2. Quick: common file operations (no native build)
echo 3. Windows: basic file operations, real disk (close regular FileLane first)
echo 4. Windows: rename only
echo Q. Quit
choice /C 1234Q /N /M "Select 1-4 or Q: "
if errorlevel 5 goto done
if errorlevel 4 goto rename
if errorlevel 3 goto native
if errorlevel 2 goto quick
python -B scripts\test-file-interactions.py plan --area all
goto report
:quick
python -B scripts\test-file-interactions.py quick --area basic
goto report
:native
python -B scripts\test-file-interactions.py native --area basic
goto report
:rename
python -B scripts\test-file-interactions.py native --area rename
:report
set "rc=%errorlevel%"
echo Exit code: %rc% ^(0=completed, 2=partial/not tested^)
pause
popd
exit /b %rc%
:args
python -B scripts\test-file-interactions.py %*
set "rc=%errorlevel%"
popd
exit /b %rc%
:done
popd
exit /b 0
