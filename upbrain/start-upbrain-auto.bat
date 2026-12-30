@echo off
chcp 65001 >nul 2>&1
title UpBrain v2.1.0 — Tự động A-Z cho mọi AI Web & Desktop
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo [LỖI] Chưa cài Node.js ^(>= 18^). Tải miễn phí tại: https://nodejs.org
  pause
  exit /b 1
)
echo [UpBrain] Đang tự động cài MCP + bật cầu nối 17800 + WinBot + tự gắn vào Gemini/AI Web...
node "%~dp0bin\upbrain.mjs" auto
pause
