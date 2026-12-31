@echo off
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo [LOI] Chua cai Node.js 18+. Tai tai: https://nodejs.org
  pause
  exit /b 1
)
node "%~dp0bin\upbrain.mjs" install-desktop
wscript //nologo "%~dp0start-upbrain-hidden.vbs"
exit /b 0
