#!/usr/bin/env bash
# Nạp biến môi trường từ .env (nếu có) và chạy MCP Server `winops-mcp` trên stdio cho AI.
set -euo pipefail

repo="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
if [[ -f "$repo/.env" ]]; then
    set -a
    # shellcheck disable=SC1091
    . "$repo/.env"
    set +a
fi

exec "$repo/.venv/bin/winops-mcp"
