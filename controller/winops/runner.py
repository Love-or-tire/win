"""Lõi dùng chung cho CLI và MCP: kiểm tra đầu vào, chạy ansible-playbook, áp dụng có xác nhận."""

import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

from . import audit, inventory

# Allowlist: playbook -> {tên biến: regex}. Ansible render Jinja trong extra-vars NGAY TRÊN
# CONTROLLER, nên không bao giờ chuyển tiếp biến lạ hay giá trị chứa ký tự như { } ' " khoảng trắng.
PLAYBOOKS: dict[str, dict[str, str]] = {
    "health_check": {},
    "service_manage": {
        "service_name": r"[A-Za-z0-9_.$-]{1,128}",
        "service_action": r"status|restart",
    },
    "app_deploy": {
        "app_name": r"[A-Za-z0-9_.-]{1,64}",
        "app_version": r"[A-Za-z0-9_.+-]{1,64}",
    },
}
DEFAULTS = {"service_manage": {"service_action": "status"}}
PLAN_TTL = timedelta(minutes=30)


class WinopsError(Exception):
    pass


def validate(playbook: str, target: str, variables: dict | None) -> dict:
    if playbook not in PLAYBOOKS:
        raise WinopsError(f"Playbook không nằm trong allowlist: {playbook!r}. Có: {', '.join(PLAYBOOKS)}")
    if target not in inventory.valid_targets():
        raise WinopsError(f"Không có group/host {target!r} trong inventory.")
    rules = PLAYBOOKS[playbook]
    clean = {**DEFAULTS.get(playbook, {}), **(variables or {})}
    if unknown := set(clean) - set(rules):
        raise WinopsError(f"Biến không được phép: {', '.join(sorted(unknown))}")
    if missing := set(rules) - set(clean):
        raise WinopsError(f"Thiếu biến: {', '.join(sorted(missing))}")
    for key, value in clean.items():
        if not isinstance(value, str) or not re.fullmatch(rules[key], value):
            raise WinopsError(f"Giá trị không hợp lệ cho {key}: {value!r}")
    return clean


def is_mutating(playbook: str, variables: dict) -> bool:
    if playbook == "service_manage":
        return variables.get("service_action") != "status"
    return playbook != "health_check"


def fingerprint() -> str:
    """Băm toàn bộ inventory/playbook/allowlist, để `apply` từ chối nếu khác lúc xem trước."""
    root = inventory.ansible_dir()
    digest = hashlib.sha256()
    for path in sorted(root.rglob("*")):
        if path.is_file() and "__pycache__" not in path.parts:
            digest.update(str(path.relative_to(root)).encode() + b"\0" + path.read_bytes() + b"\0")
    return digest.hexdigest()


def ansible_playbook_bin() -> str:
    sibling = Path(sys.executable).with_name("ansible-playbook")
    found = os.environ.get("WINOPS_ANSIBLE_PLAYBOOK") or (str(sibling) if sibling.exists() else None)
    found = found or shutil.which("ansible-playbook")
    if not found:
        raise WinopsError("Không tìm thấy ansible-playbook. Cài: pip install -e '.[ansible]'")
    return found


def execute(playbook: str, target: str, variables: dict | None = None, *, caller: str, check: bool,
            forks: int = 5, timeout: int = 120, max_runtime: int = 1800,
            parent_id: str | None = None) -> str:
    """Chạy một playbook trong allowlist, ghi audit, trả về task_id."""
    variables = validate(playbook, target, variables)
    if not (1 <= forks <= 50 and 1 <= timeout <= 3600):
        raise WinopsError("forks phải trong 1..50, timeout trong 1..3600.")
    binary = ansible_playbook_bin()
    root = inventory.ansible_dir()

    if check:
        confirm = "planned" if is_mutating(playbook, variables) else "not_required"
    else:
        confirm = "confirmed" if is_mutating(playbook, variables) else "not_required"
    task_id = uuid.uuid4().hex[:12]
    audit.start_task(
        task_id=task_id, parent_id=parent_id, caller=caller, playbook=playbook, target=target,
        params={"vars": variables, "forks": forks, "timeout": timeout},
        dry_run=int(check), confirm_status=confirm, fingerprint=fingerprint(),
    )

    cmd = [binary, "-i", str(root / "inventory.yml"), str(root / "playbooks" / f"{playbook}.yml"),
           "--limit", target, "--forks", str(forks), "--timeout", str(timeout)]
    if variables:
        cmd += ["--extra-vars", json.dumps(variables)]
    if check:
        cmd += ["--check", "--diff"]

    with tempfile.TemporaryDirectory(prefix="winops-") as tmp:
        events_file = Path(tmp) / "events.jsonl"
        env = {
            **os.environ,
            "ANSIBLE_CONFIG": str(root / "ansible.cfg"),
            "ANSIBLE_CALLBACKS_ENABLED": "winops_jsonl",
            "ANSIBLE_FORCE_COLOR": "0",
            "WINOPS_EVENTS": str(events_file),
        }
        code, out, err = -1, "", "Bị gián đoạn trước khi có kết quả."
        try:
            code, out, err = _run(cmd, env, root, max_runtime)
        finally:
            events = []
            if events_file.exists():
                events = [json.loads(line) for line in events_file.read_text("utf-8").splitlines()]
            audit.finish_task(task_id, code, out, err, events)
    return task_id


def _run(cmd: list[str], env: dict, cwd: Path, max_runtime: int) -> tuple[int, str, str]:
    # stdin=DEVNULL: không để ansible/ssh đọc mất luồng JSON-RPC của MCP.
    proc = subprocess.Popen(cmd, env=env, cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, text=True, errors="replace", start_new_session=True)
    try:
        out, err = proc.communicate(timeout=max_runtime)
        return proc.returncode, out, err
    except subprocess.TimeoutExpired:
        os.killpg(proc.pid, signal.SIGKILL)
        out, err = proc.communicate()
        return 124, out, f"{err}\nQuá {max_runtime}s, đã dừng tiến trình."
    except BaseException:
        os.killpg(proc.pid, signal.SIGKILL)
        raise


def check_applicable(task_id: str) -> dict:
    """Kế hoạch chỉ áp dụng được khi: là bản xem trước thành công, chưa dùng, còn mới, mã chưa đổi."""
    task = audit.get_task(task_id)
    if task is None:
        raise WinopsError(f"Không có task {task_id}.")
    if not task["dry_run"] or task["confirm_status"] != "planned":
        raise WinopsError(f"Task {task_id} không phải kế hoạch đang chờ (trạng thái {task['confirm_status']}).")
    if task["exit_code"] != 0:
        raise WinopsError(f"Bản xem trước lỗi (mã {task['exit_code']}), không áp dụng.")
    if datetime.now(timezone.utc) - datetime.fromisoformat(task["created_utc"]) > PLAN_TTL:
        raise WinopsError("Kế hoạch đã quá 30 phút, hãy xem trước lại.")
    if task["fingerprint"] != fingerprint():
        raise WinopsError("Inventory/playbook/allowlist đã đổi sau khi xem trước, hãy xem trước lại.")
    return task


def ask_human(prompt: str) -> bool:
    """Hỏi y/N trực tiếp trên terminal điều khiển. Pipe `yes |` hay stdin của AI không trả lời được."""
    try:
        with open("/dev/tty", "r+b", buffering=0) as tty:
            tty.write(f"{prompt} [y/N] ".encode())
            return tty.readline().decode(errors="replace").strip().lower() in ("y", "yes")
    except OSError as exc:
        raise WinopsError("Cần terminal tương tác để xác nhận thay đổi.") from exc


def apply(task_id: str, *, caller: str, max_runtime: int = 1800) -> str | None:
    """Áp dụng một kế hoạch sau khi người dùng gõ y. Trả về None nếu từ chối."""
    task = check_applicable(task_id)
    params = task["params"]
    what = f"{task['playbook']} trên '{task['target']}' {params['vars']}"
    if not ask_human(f"Áp dụng THẬT {what}?"):
        audit.set_confirm(task_id, "declined", expected="planned")
        return None
    check_applicable(task_id)  # kiểm tra lại: người dùng có thể đã để câu hỏi chờ lâu
    if not audit.set_confirm(task_id, "confirmed", expected="planned"):
        raise WinopsError("Kế hoạch này vừa được dùng ở nơi khác.")
    return execute(task["playbook"], task["target"], params["vars"], caller=caller, check=False,
                   forks=params["forks"], timeout=params["timeout"], max_runtime=max_runtime,
                   parent_id=task_id)


def summarize(task: dict) -> list[dict]:
    """Gộp kết quả theo host."""
    rows: dict[str, dict] = {}
    for event in task["hosts"]:
        row = rows.setdefault(event["host"], {"host": event["host"], "status": "ok", "changed": 0, "detail": []})
        result = event["result"]
        row["changed"] += event["changed"]
        if event["status"] in ("failed", "unreachable"):
            row["status"] = event["status"]
            row["detail"].append(f"{event['step']}: {result.get('msg') or event['stderr']}")
        elif event["status"] == "ok" and result.get("msg") is not None:
            row["detail"].append(str(result["msg"]))
    return list(rows.values())
