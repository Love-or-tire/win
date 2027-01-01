#!/usr/bin/env bash
# Cài bộ điều khiển bộ não UpBrain (Discord Bot + MCP Server) trên máy Linux.
set -euo pipefail

repo="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
step() { printf '\n==> %s\n' "$*"; }

[[ $EUID -ne 0 ]] || { echo "Đừng chạy bằng sudo: CLI và .venv nên thuộc user của bạn." >&2; exit 1; }

step "Cài đặt winops + Discord Bot + MCP Server trong $repo/.venv"
[[ -x "$repo/.venv/bin/pip" ]] || python3 -m venv "$repo/.venv"
"$repo/.venv/bin/pip" install -q -e "$repo"

mkdir -p "$HOME/.local/bin"
ln -sfn "$repo/.venv/bin/winops" "$HOME/.local/bin/winops"
ln -sfn "$repo/.venv/bin/winops-discord" "$HOME/.local/bin/winops-discord"
ln -sfn "$repo/.venv/bin/winops-mcp" "$HOME/.local/bin/winops-mcp"
chmod +x "$repo/scripts/run-discord-bot.sh" "$repo/scripts/run-mcp.sh"

step "Xong! Điền thông số vào $repo/.env rồi chạy: $repo/scripts/run-discord-bot.sh"
echo "Xem hướng dẫn chi tiết tại: $repo/docs/brain.md"
