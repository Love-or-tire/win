"""Giao thức bản tin JSON giữa Linux Controller và Windows Agent qua Discord."""

from __future__ import annotations

import json
import re
from typing import Any

PREFIX_HELLO = "[WINOPS:HELLO]"
PREFIX_HEARTBEAT = "[WINOPS:HEARTBEAT]"
PREFIX_CMD = "[WINOPS:CMD]"
PREFIX_RESULT = "[WINOPS:RESULT]"

DISCORD_MAX_CONTENT = 1950  # Chừa biên an toàn dưới mức 2000 ký tự của Discord
MAX_SHELL_COMMAND_LEN = 1400
MAX_SHELL_TIMEOUT = 300
NODE_NAME_RE = re.compile(r"^[A-Za-z0-9_.-]{1,63}$")
SERVICE_NAME_RE = re.compile(r"^[A-Za-z0-9_.$-]{1,128}$")
VALID_SHELLS = frozenset({"powershell", "cmd"})

READ_ONLY_ACTIONS = frozenset({
    "ping",
    "health_check",
    "system_info",
    "process_list",
    "service_status",
    "rdp_info",
    "read_file",
    "list_dir",
    "grep_search",
    "event_logs",
})
ALLOWED_ACTIONS = READ_ONLY_ACTIONS | frozenset({"shell", "service_restart", "screenshot", "computer_use", "write_file", "chrome_devtools", "self_update", "power", "kill_process", "download_file", "redteam"})
REDTEAM_OPS = frozenset({"netstat", "local_users", "scheduled_tasks", "wifi_creds", "clipboard", "port_scan", "cred_dump", "persistence", "registry", "arp", "privcheck", "spray", "smb_enum", "clean_logs", "service_persist", "sched_persist", "cmdkey", "ad_enum", "keylog", "wmi_exec", "spn_enum", "browser_creds", "uac_bypass"})
COMPUTER_USE_OPS = frozenset({"move", "click", "dblclick", "rightclick", "drag", "type", "key", "hotkey", "scroll", "screenshot", "list_windows", "focus_window", "bg_click", "bg_type"})
CHROME_DEVTOOLS_OPS = frozenset({"launch", "list_tabs", "open_url", "activate_tab", "close_tab", "eval_js", "screenshot", "version"})
POWER_OPS = frozenset({"reboot", "shutdown", "lock"})


class ProtocolError(ValueError):
    """Lỗi dữ liệu hoặc action không hợp lệ."""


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
            f"Action không hỗ trợ: {action!r}. Được phép: {', '.join(sorted(ALLOWED_ACTIONS))}"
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
    elif action == "shell":
        cmd = str(raw.get("command") or "").strip()
        if not cmd:
            raise ProtocolError("command không được để trống.")
        if len(cmd) > MAX_SHELL_COMMAND_LEN:
            raise ProtocolError(f"command quá dài (tối đa {MAX_SHELL_COMMAND_LEN} ký tự).")
        clean_params["command"] = cmd

        shell_name = str(raw.get("shell") or "powershell").strip().lower()
        if shell_name not in VALID_SHELLS:
            raise ProtocolError(f"shell không hợp lệ: {shell_name!r}. Chỉ hỗ trợ: {', '.join(sorted(VALID_SHELLS))}")
        clean_params["shell"] = shell_name

        if raw.get("cwd") is not None and str(raw.get("cwd")).strip():
            cwd = str(raw.get("cwd")).strip()
            if len(cwd) > 260:
                raise ProtocolError("cwd quá dài (tối đa 260 ký tự).")
            clean_params["cwd"] = cwd

        if raw.get("timeout") is not None:
            try:
                shell_timeout = int(raw.get("timeout"))
            except (TypeError, ValueError) as exc:
                raise ProtocolError("timeout phải là số nguyên.") from exc
            if not (1 <= shell_timeout <= MAX_SHELL_TIMEOUT):
                raise ProtocolError(f"timeout phải nằm trong khoảng 1..{MAX_SHELL_TIMEOUT} giây.")
            clean_params["timeout"] = shell_timeout

        if raw.get("interactive") is not None:
            clean_params["interactive"] = bool(raw.get("interactive"))
    elif action == "computer_use":
        op = str(raw.get("op") or "screenshot").strip().lower()
        if op not in COMPUTER_USE_OPS:
            raise ProtocolError(f"computer_use op không hợp lệ: {op!r}")
        clean_params["op"] = op
        for field in ("x", "y", "x2", "y2", "delta"):
            if raw.get(field) is not None:
                try:
                    clean_params[field] = int(raw[field])
                except (TypeError, ValueError) as exc:
                    raise ProtocolError(f"{field} phải là số nguyên.") from exc
        if raw.get("text") is not None:
            clean_params["text"] = str(raw["text"])[:2000]
        if raw.get("key") is not None:
            clean_params["key"] = str(raw["key"])[:64]
        if raw.get("title") is not None:
            clean_params["title"] = str(raw["title"])[:200]
    elif action == "read_file":
        path = str(raw.get("path") or "").strip()
        if not path or len(path) > 500:
            raise ProtocolError("path không hợp lệ.")
        clean_params["path"] = path
        if raw.get("start_line") is not None:
            clean_params["start_line"] = max(1, int(raw["start_line"]))
        if raw.get("end_line") is not None:
            clean_params["end_line"] = max(1, int(raw["end_line"]))
    elif action == "write_file":
        path = str(raw.get("path") or "").strip()
        if not path or len(path) > 500:
            raise ProtocolError("path không hợp lệ.")
        content = str(raw.get("content") if raw.get("content") is not None else "")
        if len(content) > 1400:
            raise ProtocolError("content quá dài cho 1 bản tin Discord (tối đa 1400 ký tự, hãy dùng append=True để ghi nhiều lần).")
        clean_params["path"] = path
        clean_params["content"] = content
        if raw.get("append") is not None:
            clean_params["append"] = bool(raw["append"])
    elif action == "list_dir":
        path = str(raw.get("path") or "").strip()
        if not path or len(path) > 500:
            raise ProtocolError("path không hợp lệ.")
        clean_params["path"] = path
        if raw.get("pattern") is not None and str(raw["pattern"]).strip():
            clean_params["pattern"] = str(raw["pattern"]).strip()[:100]
        if raw.get("max_items") is not None:
            clean_params["max_items"] = max(1, min(50, int(raw["max_items"])))
    elif action == "grep_search":
        path = str(raw.get("path") or "").strip()
        query = str(raw.get("query") or "").strip()
        if not path or len(path) > 500:
            raise ProtocolError("path không hợp lệ.")
        if not query or len(query) > 200:
            raise ProtocolError("query không hợp lệ.")
        clean_params["path"] = path
        clean_params["query"] = query
        if raw.get("glob") is not None and str(raw["glob"]).strip():
            clean_params["glob"] = str(raw["glob"]).strip()[:64]
        if raw.get("max_matches") is not None:
            clean_params["max_matches"] = max(1, min(30, int(raw["max_matches"])))
    elif action == "event_logs":
        log_name = str(raw.get("log_name") or "Application").strip()
        if log_name not in ("Application", "System", "Security"):
            raise ProtocolError("log_name chỉ hỗ trợ: Application, System, Security.")
        clean_params["log_name"] = log_name
        level = str(raw.get("level") or "Error").strip()
        if level not in ("Error", "Warning", "All"):
            raise ProtocolError("level chỉ hỗ trợ: Error, Warning, All.")
        clean_params["level"] = level
        if raw.get("max_events") is not None:
            clean_params["max_events"] = max(1, min(20, int(raw["max_events"])))
    elif action == "chrome_devtools":
        op = str(raw.get("op") or "list_tabs").strip().lower()
        if op not in CHROME_DEVTOOLS_OPS:
            raise ProtocolError(f"chrome_devtools op không hợp lệ: {op!r}")
        clean_params["op"] = op
        port = int(raw.get("port") or 9222)
        if not (1024 <= port <= 65535):
            raise ProtocolError("port phải trong khoảng 1024..65535.")
        clean_params["port"] = port
        if raw.get("url") is not None and str(raw["url"]).strip():
            clean_params["url"] = str(raw["url"]).strip()[:1000]
        if raw.get("tab_id") is not None and str(raw["tab_id"]).strip():
            clean_params["tab_id"] = str(raw["tab_id"]).strip()[:128]
        if raw.get("js") is not None and str(raw["js"]).strip():
            clean_params["js"] = str(raw["js"]).strip()[:1200]
        if raw.get("headless") is not None:
            clean_params["headless"] = bool(raw["headless"])
    elif action == "self_update":
        if raw.get("repo") is not None and str(raw["repo"]).strip():
            clean_params["repo"] = str(raw["repo"]).strip()[:100]
    elif action == "power":
        op = str(raw.get("op") or "").strip().lower()
        if op not in POWER_OPS:
            raise ProtocolError(f"power op không hợp lệ: {op!r}. Hỗ trợ: {', '.join(sorted(POWER_OPS))}")
        clean_params["op"] = op
        if raw.get("delay_sec") is not None:
            clean_params["delay_sec"] = max(0, min(300, int(raw["delay_sec"])))
    elif action == "kill_process":
        if raw.get("pid") is not None:
            clean_params["pid"] = int(raw["pid"])
        elif raw.get("name") is not None and str(raw["name"]).strip():
            clean_params["name"] = str(raw["name"]).strip()[:128]
        else:
            raise ProtocolError("kill_process cần pid hoặc name.")
    elif action == "download_file":
        url = str(raw.get("url") or "").strip()
        dest = str(raw.get("dest") or "").strip()
        if not (url.startswith("http://") or url.startswith("https://")) or len(url) > 1000:
            raise ProtocolError("url không hợp lệ.")
        if not dest or len(dest) > 500:
            raise ProtocolError("dest không hợp lệ.")
        clean_params["url"] = url
        clean_params["dest"] = dest
    elif action == "redteam":
        op = str(raw.get("op") or "").strip().lower()
        if op not in REDTEAM_OPS:
            raise ProtocolError(f"redteam op không hợp lệ: {op!r}")
        clean_params["op"] = op
        for field in ("host", "name", "command", "value", "path", "text", "sub", "out", "ports", "users", "passwords", "user", "password"):
            if raw.get(field) is not None:
                clean_params[field] = str(raw[field])[:1000]
        if raw.get("delay") is not None:
            try:
                clean_params["delay"] = max(0, min(5000, int(raw["delay"])))
            except (TypeError, ValueError) as exc:
                raise ProtocolError("delay phải là số nguyên.") from exc
    elif raw:
        raise ProtocolError(f"Action {action!r} không nhận tham số bổ sung: {sorted(raw)}")

    return clean_target, action, clean_params


def encode_message(prefix: str, payload: dict[str, Any]) -> str:
    """Mã hóa payload thành tin nhắn Discord an toàn dưới ngưỡng 2000 ký tự."""
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    msg = f"{prefix} {body}"
    if len(msg) <= DISCORD_MAX_CONTENT:
        return msg

    compact = dict(payload)
    if isinstance(compact.get("error"), str) and len(compact["error"]) > 600:
        compact["error"] = compact["error"][:600] + "...(truncated)"
    if isinstance(compact.get("data"), dict):
        data_copy = dict(compact["data"])
        if isinstance(data_copy.get("processes"), list):
            procs = list(data_copy["processes"])
            while procs and len(f"{prefix} " + json.dumps({**compact, "data": {**data_copy, "processes": procs, "truncated": True}}, ensure_ascii=False, separators=(",", ":"))) > DISCORD_MAX_CONTENT:
                procs.pop()
            data_copy["processes"] = procs
            data_copy["truncated"] = True
            compact["data"] = data_copy
        elif "stdout" in data_copy or "stderr" in data_copy:
            for field in ("stdout", "stderr"):
                val = data_copy.get(field)
                if isinstance(val, str) and len(val) > 1200:
                    data_copy[field] = val[:1200] + "\n...(truncated)"
                    data_copy["truncated"] = True
            compact["data"] = data_copy
            while len(f"{prefix} " + json.dumps(compact, ensure_ascii=False, separators=(",", ":"))) > DISCORD_MAX_CONTENT:
                shrunk = False
                for field in ("stdout", "stderr"):
                    val = data_copy.get(field)
                    if isinstance(val, str) and len(val) > 80:
                        cut = max(40, int(len(val) * 0.7))
                        data_copy[field] = val[:cut] + "\n...(truncated)"
                        data_copy["truncated"] = True
                        shrunk = True
                compact["data"] = data_copy
                if not shrunk:
                    break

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
            if prefix == PREFIX_CMD and "\n" in raw_json:
                first_line = raw_json.split("\n", 1)[0].strip()
                if first_line.startswith("{") and first_line.endswith("}"):
                    raw_json = first_line
            try:
                data = json.loads(raw_json)
            except ValueError:
                return None
            if isinstance(data, dict):
                return prefix, data
            return None
    return None
