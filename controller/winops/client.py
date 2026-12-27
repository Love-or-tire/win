"""Gửi lệnh từ máy Linux (CLI / MCP) xuống máy Windows qua Discord (có xử lý Rate Limit 429 & chạy song song)."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import os
import time
import urllib.error
import urllib.request
from typing import Any

from . import deploy, protocol, store

DISCORD_API = "https://discord.com/api/v10"
MAX_PARALLEL_DISPATCH = 8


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


def _post_discord_json(url: str, token: str, payload: dict[str, Any], max_retries: int = 4) -> dict[str, Any]:
    data = json.dumps(payload).encode("utf-8")
    headers = {
        "Authorization": f"Bot {token}",
        "Content-Type": "application/json",
        "User-Agent": "WinOps-Client/0.3",
    }
    for attempt in range(max_retries):
        req = urllib.request.Request(url, data=data, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as exc:
            if exc.code == 429 and attempt < max_retries - 1:
                retry_after = 1.5
                try:
                    body = json.loads(exc.read().decode("utf-8", errors="replace"))
                    retry_after = float(body.get("retry_after", retry_after))
                except Exception:
                    header_ra = exc.headers.get("Retry-After")
                    if header_ra:
                        try:
                            retry_after = float(header_ra)
                        except ValueError:
                            pass
                time.sleep(min(max(retry_after, 0.2), 15.0))
                continue
            if 500 <= exc.code < 600 and attempt < max_retries - 1:
                time.sleep(0.8 * (attempt + 1))
                continue
            raise RuntimeError(f"Discord API trả mã lỗi HTTP {exc.code}: {exc.reason}") from exc
        except urllib.error.URLError as exc:
            if attempt < max_retries - 1:
                time.sleep(0.8 * (attempt + 1))
                continue
            raise RuntimeError(f"Gửi lệnh lên Discord thất bại: {exc}") from exc
    raise RuntimeError("Gửi lệnh lên Discord vượt quá số lần thử lại.")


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
    _post_discord_json(f"{DISCORD_API}/channels/{channel_id}/messages", token, {"content": content})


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
    is_broadcast = clean_target.lower() == "all"
    expected_online = len([n for n in store.list_nodes() if n["online"]]) if is_broadcast else 1
    deadline = time.monotonic() + max(5, min(timeout_sec, 60))

    while time.monotonic() < deadline:
        latest = store.get_task(task["task_id"])
        if latest and latest["status"] in ("done", "failed", "partial_failed"):
            if not is_broadcast:
                return latest
            # Với target='all', trả ngay khi đã đủ số máy online phản hồi
            responded = len(latest["result_data"]) if isinstance(latest.get("result_data"), dict) else 0
            if expected_online > 0 and responded >= expected_online:
                return latest
        time.sleep(0.2)

    latest = store.get_task(task["task_id"])
    if latest and latest["status"] == "sent":
        store.set_task_status(task["task_id"], "timeout", expected="sent")
        latest = store.get_task(task["task_id"])
    return latest or task


def dispatch_many_and_wait(
    *,
    caller: str,
    targets: list[str],
    action: str,
    params: dict[str, Any] | None = None,
    timeout_sec: int = 25,
    allow_mutating: bool = False,
) -> list[dict[str, Any]]:
    """Gửi lệnh song song tới nhiều máy Windows cùng lúc, giữ đúng thứ tự danh sách targets."""
    if not targets:
        return []
    if len(targets) == 1:
        return [
            dispatch_and_wait(
                caller=caller,
                target=targets[0],
                action=action,
                params=params,
                timeout_sec=timeout_sec,
                allow_mutating=allow_mutating,
            )
        ]

    results: dict[str, dict[str, Any]] = {}
    workers = min(MAX_PARALLEL_DISPATCH, len(targets))
    with ThreadPoolExecutor(max_workers=workers) as pool:
        fut_map = {
            pool.submit(
                dispatch_and_wait,
                caller=caller,
                target=node_name,
                action=action,
                params=params,
                timeout_sec=timeout_sec,
                allow_mutating=allow_mutating,
            ): node_name
            for node_name in targets
        }
        for fut in as_completed(fut_map):
            node_name = fut_map[fut]
            try:
                results[node_name] = fut.result()
            except Exception as exc:
                results[node_name] = {
                    "task_id": "error",
                    "target": node_name,
                    "action": action,
                    "status": "failed",
                    "error": str(exc),
                    "result_data": None,
                }
    return [results[t] for t in targets]
