"""Gửi lệnh từ máy Linux (CLI / MCP) xuống máy Windows qua Discord và chờ kết quả trong SQLite."""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from . import deploy, protocol, store

DISCORD_API = "https://discord.com/api/v10"


def load_dotenv_if_present() -> None:
    """Nạp nhẹ các biến từ <repo>/.env nếu chưa có trong os.environ."""
    env_file = deploy.repo_root() / ".env"
    if not env_file.is_file():
        return
    for raw in env_file.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip().strip("'\"")
        if key and key not in os.environ:
            os.environ[key] = val


def send_discord_command(task: dict[str, Any]) -> None:
    load_dotenv_if_present()
    token = (os.environ.get("WINOPS_DISCORD_TOKEN") or "").strip()
    channel_id = (os.environ.get("WINOPS_DISCORD_CHANNEL_ID") or "").strip()
    if not token or not channel_id:
        raise RuntimeError("Thiếu WINOPS_DISCORD_TOKEN hoặc WINOPS_DISCORD_CHANNEL_ID (kiểm tra file .env).")
    content = protocol.encode_message(
        protocol.PREFIX_CMD,
        {
            "task_id": task["task_id"],
            "target": task["target"],
            "action": task["action"],
            "params": task["params"],
        },
    )
    req = urllib.request.Request(
        f"{DISCORD_API}/channels/{channel_id}/messages",
        data=json.dumps({"content": content}).encode("utf-8"),
        headers={
            "Authorization": f"Bot {token}",
            "Content-Type": "application/json",
            "User-Agent": "WinOps-Client/0.2",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            resp.read()
    except urllib.error.URLError as exc:
        raise RuntimeError(f"Gửi lệnh lên Discord thất bại: {exc}") from exc


def dispatch_and_wait(
    *,
    caller: str,
    target: str,
    action: str,
    params: dict[str, Any] | None = None,
    timeout_sec: int = 25,
    allow_mutating: bool = False,
) -> dict[str, Any]:
    clean_target, clean_action, clean_params = protocol.validate_command(target, action, params)
    if protocol.is_mutating(clean_action) and not allow_mutating:
        raise protocol.ProtocolError("Action thay đổi hệ thống cần xác nhận trước khi chạy.")
    task = store.create_task(
        caller=caller,
        target=clean_target,
        action=clean_action,
        params=clean_params,
        status="sent",
    )
    send_discord_command(task)
    deadline = time.monotonic() + max(5, min(timeout_sec, 60))
    while time.monotonic() < deadline:
        latest = store.get_task(task["task_id"])
        if latest and latest["status"] in ("done", "failed"):
            return latest
        time.sleep(0.5)
    store.set_task_status(task["task_id"], "timeout", expected="sent")
    return store.get_task(task["task_id"]) or task
