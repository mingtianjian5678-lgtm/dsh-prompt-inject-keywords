@echo off
setlocal
rem 脚本与本 cmd 同目录，用 %~dp0 定位，不写死绝对路径
set SCRIPT=%~dp0dsh-rules.ps1
where pwsh >nul 2>nul
if %errorlevel%==0 (
  pwsh -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%" %*
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%" %*
)
if "%~1"=="" (
  echo.
  pause
)
endlocal
