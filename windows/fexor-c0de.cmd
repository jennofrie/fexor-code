@echo off
setlocal
if not defined FEXOR_PROFILE set "FEXOR_PROFILE=refuseless"
powershell.exe -NoLogo -NoProfile -File "%~dp0launch-deepseek.ps1" %*
exit /b %ERRORLEVEL%
