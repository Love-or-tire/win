@echo off
title UpBrain v2.2.0 - Local Coding Bridge
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo [LOI] Chua cai Node.js 18+. Tai tai: https://nodejs.org
  pause
  exit /b 1
)
start "" "http://127.0.0.1:17800/"
node "%~dp0bin\upbrain.mjs" serve
pause
