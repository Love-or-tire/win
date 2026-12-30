#!/usr/bin/env bash
set -e
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if ! command -v node >/dev/null 2>&1; then
  echo "[LỖI] Chưa cài Node.js (>= 18). Tải tại: https://nodejs.org"
  exit 1
fi
echo "[UpBrain] Đang bật cầu nối điều khiển máy cục bộ tại http://127.0.0.1:17800 ..."
(sleep 1 && (xdg-open "http://127.0.0.1:17800/" >/dev/null 2>&1 || open "http://127.0.0.1:17800/" >/dev/null 2>&1 || true)) &
exec node "$DIR/bin/upbrain.mjs" serve "$@"
