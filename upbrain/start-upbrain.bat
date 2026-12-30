@echo off
chcp 65001 >nul 2>&1
title UpBrain v2.1.0 — Cầu nối máy cục bộ cho mọi AI bản chat miễn phí
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo [LỖI] Chưa cài Node.js ^(>= 18^). Tải miễn phí tại: https://nodejs.org
  pause
  exit /b 1
)
echo [UpBrain] Đang bật cầu nối điều khiển máy cục bộ tại http://127.0.0.1:17800 ...
echo [UpBrain] Mở trang http://127.0.0.1:17800 để cài Userscript hoặc dùng bàn relay cho bất kỳ AI miễn phí nào!
start "" "http://127.0.0.1:17800/"
node "%~dp0bin\upbrain.mjs" serve
pause
