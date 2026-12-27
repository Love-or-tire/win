"""Giao thức bản tin JSON và allowlist tác vụ an toàn giữa Linux Controller và Windows Agent qua Discord."""

from __future__ import annotations

import json
import re
from typing import Any

PREFIX_HELLO = "[WINOPS:HELLO]"
PREFIX_HEARTBEAT = "[WINOPS:HEARTBEAT]"
PREFIX_CMD = "[WINOPS:CMD]"
PREFIX_RESULT = "[WINOPS:RESULT]"

DISCORD_MAX_CONTENT = 1950  # Chừa biên an toàn dưới mức 2000 ký tự của Discord
NODE_NAME_RE = re.compile(r"^[A-Za-z0-9_.-]{1,63}$")
SERVICE_NAME_RE = re.compile(r"^[A-Za-z0-9_.$-]{1,128}$")

# Allowlist cứng: KHÔNG có action thực thi shell/PowerShell tùy ý.
READ_ONLY_ACTIONS = frozenset({
    "ping",
    "health_check",
    "system_info",
    "process_list",
    "service_status",
    "rdp_info",
})
MUTATING_ACTIONS = frozenset({
    "service_restart",
})
ALLOWED_ACTIONS = READ_ONLY_ACTIONS | MUTATING_ACTIONS

DEFAULT_ALLOWED_SERVICES = (
    "Spooler",
    "wuauserv",
    "W32Time",
    "TermService",
    "Winmgmt",
)


class ProtocolError(ValueError):
    """Lỗi dữ liệu hoặc action nằm ngoài allowlist."""


def validate_node_name(name: str, *, allow_all: bool = False) -> str:
    cleaned = name.strip()
    if allow_all and cleaned.lower() == "all":
        return "all"
    if not NODE_NAME_RE.fullmatch(cleaned):
        raise ProtocolError(f"Tên máy không hợp lệ: {name!r}")
    return cleaned


def validate_command(target: str, action: str, params: dict[str, Any] | None = None) -> tuple[str, str, dict[str, Any]]:
    clean_target = validate_node_name(target, allow_all=True)
    if action not in ALLOWED_ACTIONS:
        raise ProtocolError(
            f"Action không nằm trong allowlist: {action!r}. Được phép: {', '.join(sorted(ALLOWED_ACTIONS))}"
        )
    raw = dict(params or {})
    clean_params: dict[str, Any] = {}

    if action in ("service_status", "service_restart"):
        svc = str(raw.get("service_name") or "").strip()
        if not SERVICE_NAME_RE.fullmatch(svc):
            raise ProtocolError(f"service_name không hợp lệ: {svc!r}")
        clean_params["service_name"] = svc
    elif action == "process_list":
        try:
            top_n = int(raw.get("top", 10))
        except (TypeError, ValueError) as exc:
            raise ProtocolError("top phải là số nguyên.") from exc
        if not (1 <= top_n <= 25):
            raise ProtocolError("top phải nằm trong khoảng 1..25.")
        clean_params["top"] = top_n
    elif raw:
        raise ProtocolError(f"Action {action!r} không nhận tham số bổ sung: {sorted(raw)}")

    return clean_target, action, clean_params


def is_mutating(action: str) -> bool:
    return action in MUTATING_ACTIONS


def encode_message(prefix: str, payload: dict[str, Any]) -> str:
    """Mã hóa payload thành tin nhắn Discord an toàn dưới ngưỡng 2000 ký tự."""
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    msg = f"{prefix} {body}"
    if len(msg) <= DISCORD_MAX_CONTENT:
        return msg

    # Nếu payload quá dài (vd: danh sách tiến trình hoặc chuỗi lỗi dài), rút gọn an toàn nhưng vẫn giữ JSON hợp lệ
    compact = dict(payload)
    if isinstance(compact.get("error"), str) and len(compact["error"]) > 600:
        compact["error"] = compact["error"][:600] + "...(truncated)"
    if isinstance(compact.get("data"), dict) and isinstance(compact["data"].get("processes"), list):
        procs = list(compact["data"]["processes"])
        while procs and len(f"{prefix} " + json.dumps({**compact, "data": {**compact["data"], "processes": procs, "truncated": True}}, ensure_ascii=False, separators=(",", ":"))) > DISCORD_MAX_CONTENT:
            procs.pop()
        compact["data"] = {**compact["data"], "processes": procs, "truncated": True}

    body = json.dumps(compact, ensure_ascii=False, separators=(",", ":"))
    msg = f"{prefix} {body}"
    if len(msg) <= DISCORD_MAX_CONTENT:
        return msg

    fallback = {
        k: compact[k]
        for k in ("task_id", "node", "target", "action", "ok")
        if k in compact
    }
    fallback["truncated"] = True
    fallback["preview"] = body[: max(100, DISCORD_MAX_CONTENT - len(prefix) - 120)]
    return f"{prefix} " + json.dumps(fallback, ensure_ascii=False, separators=(",", ":"))


def decode_message(content: str) -> tuple[str, dict[str, Any]] | None:
    text = (content or "").strip()
    for prefix in (PREFIX_HELLO, PREFIX_HEARTBEAT, PREFIX_CMD, PREFIX_RESULT):
        if text.startswith(prefix):
            raw_json = text[len(prefix):].strip()
            try:
                data = json.loads(raw_json)
            except ValueError:
                return None
            if isinstance(data, dict):
                return prefix, data
            return None
    return None
