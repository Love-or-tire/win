import asyncio
import shutil
import sys
from pathlib import Path

import pytest

from winops import audit, deploy, inventory, runner

REPO = Path(__file__).resolve().parents[1]

INVENTORY = """
all:
  children:
    windows:
      vars: {ansible_connection: ssh, ansible_shell_type: powershell}
      children:
        lab:
          hosts:
            lab-pc01: {ansible_host: lab-pc01.example.ts.net}
"""

FAKE_ANSIBLE = f"""#!{sys.executable}
import json, os, sys
with open(os.environ["WINOPS_EVENTS"], "w") as fh:
    fh.write(json.dumps({{"host": "lab-pc01", "task": "t", "status": "ok", "changed": False,
                          "stdout": "out", "stderr": "", "msg": "hi", "result": {{"msg": "hi"}}}}) + "\\n")
print(" ".join(sys.argv[1:]))
"""


@pytest.fixture(autouse=True)
def env(tmp_path, monkeypatch):
    shutil.copytree(REPO / "ansible", tmp_path / "ansible")
    (tmp_path / "ansible" / "inventory.yml").write_text(INVENTORY)
    fake = tmp_path / "ansible-playbook"
    fake.write_text(FAKE_ANSIBLE)
    fake.chmod(0o755)
    monkeypatch.setenv("WINOPS_ANSIBLE_DIR", str(tmp_path / "ansible"))
    monkeypatch.setenv("WINOPS_DB", str(tmp_path / "audit.db"))
    monkeypatch.setenv("WINOPS_ANSIBLE_PLAYBOOK", str(fake))
    return tmp_path


def plan():
    return runner.execute("service_manage", "lab", {"service_name": "Spooler", "service_action": "restart"},
                          caller="test", check=True)


def test_inventory_groups():
    hosts = inventory.load_hosts()
    assert hosts["lab-pc01"]["groups"] == ["windows", "lab"]
    assert hosts["lab-pc01"]["vars"]["ansible_shell_type"] == "powershell"


@pytest.mark.parametrize("playbook,target,variables", [
    ("../evil", "lab", {}),
    ("health_check", "all:!lab", {}),
    ("health_check", "lab", {"ansible_ssh_common_args": "-oProxyCommand=id"}),
    ("service_manage", "lab", {"service_name": "{{lookup('pipe','id')}}"}),
    ("service_manage", "lab", {"service_name": "Spooler", "allowed_services": "x"}),
    ("service_manage", "lab", {"service_name": "Spooler", "service_action": "stop"}),
    ("app_deploy", "lab", {"app_name": "example-app"}),
])
def test_rejects_unsafe_input(playbook, target, variables):
    with pytest.raises(runner.WinopsError):
        runner.validate(playbook, target, variables)


def test_plan_is_check_mode_and_audited():
    task = audit.get_task(plan())
    assert "--check --diff" in task["stdout"]
    assert (task["dry_run"], task["confirm_status"], task["exit_code"]) == (1, "planned", 0)
    assert task["hosts"][0]["stdout"] == "out"


def test_apply_once_after_yes(monkeypatch):
    monkeypatch.setattr(runner, "ask_human", lambda prompt: True)
    task_id = plan()
    applied = audit.get_task(runner.apply(task_id, caller="test"))
    assert applied["parent_id"] == task_id and not applied["dry_run"]
    assert "--check" not in applied["stdout"]
    with pytest.raises(runner.WinopsError):
        runner.apply(task_id, caller="test")


def test_apply_declined(monkeypatch):
    monkeypatch.setattr(runner, "ask_human", lambda prompt: False)
    task_id = plan()
    assert runner.apply(task_id, caller="test") is None
    assert audit.get_task(task_id)["confirm_status"] == "declined"
    assert len(audit.history()) == 1


def test_apply_refused_when_files_change(env):
    task_id = plan()
    with (env / "ansible" / "group_vars" / "all.yml").open("a") as fh:
        fh.write("# changed\n")
    with pytest.raises(runner.WinopsError, match="đã đổi"):
        runner.check_applicable(task_id)


def test_hard_timeout(env):
    (env / "ansible-playbook").write_text("#!/bin/sh\nsleep 30\n")
    task_id = runner.execute("health_check", "lab", caller="test", check=True, max_runtime=1)
    assert audit.get_task(task_id)["exit_code"] == 124


def test_mcp_exposes_only_safe_tools():
    pytest.importorskip("fastmcp")
    from fastmcp import Client

    from winops.mcp_server import mcp

    async def names():
        async with Client(mcp) as client:
            return {tool.name for tool in await client.list_tools()}

    assert asyncio.run(names()) == {"list_nodes", "check_health", "plan_task", "get_task_result"}


def test_add_node(monkeypatch):
    monkeypatch.setattr(inventory, "tailscale_peers",
                        lambda: {"pc2.example.ts.net": {"online": True, "ip": "100.1.1.1"}})
    assert deploy.add_node("PC2", "office", "winadmin") == "pc2.example.ts.net"
    assert inventory.load_hosts()["PC2"]["groups"] == ["windows", "office"]
    with pytest.raises(ValueError):
        deploy.add_node("unknown", "office", "winadmin")


def test_windows_command_pins_commit_and_hash(env, monkeypatch):
    import hashlib
    import subprocess

    (env / "scripts").mkdir()
    (env / deploy.SCRIPT).write_bytes(b"script")
    key = env / "k.pub"
    key.write_text("ssh-ed25519 AAAA me\'s\n")

    def git(*args):
        subprocess.run(["git", "-C", str(env), "-c", "user.name=t", "-c", "user.email=t@t", *args],
                       check=True, capture_output=True)

    git("init", "-q")
    git("add", deploy.SCRIPT)
    git("commit", "-qm", "x")
    command = deploy.windows_command(key, "owner/repo")
    assert hashlib.sha256(b"script").hexdigest().upper() in command
    assert "me\'\'s" in command and "/owner/repo/" in command
    (env / deploy.SCRIPT).write_bytes(b"changed")
    with pytest.raises(ValueError, match="chưa commit"):
        deploy.windows_command(key, "owner/repo")
