@echo off
chcp 65001 >nul 2>&1
title UpBrain v2.1.0 — Gemini Web + Cầu nối máy cục bộ (Chrome CDP)
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo [LỖI] Chưa cài Node.js ^(>= 18^). Tải miễn phí tại: https://nodejs.org
  pause
  exit /b 1
)
echo [UpBrain] Đang mở Google Chrome + Gemini Web và tự gắn cầu nối UpBrain...
node "%~dp0bin\upbrain.mjs" gemini
pause
