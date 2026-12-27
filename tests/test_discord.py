import hashlib
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from winops import audit, deploy, discord_bot, inventory, runner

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


def _init_git_with_scripts(env):
    (env / "scripts").mkdir(exist_ok=True)
    (env / deploy.SCRIPT).write_bytes(b"setup-script")
    (env / deploy.DISCORD_AGENT_SCRIPT).write_bytes(b"agent-script")

    def git(*args):
        subprocess.run(
            ["git", "-C", str(env), "-c", "user.name=t", "-c", "user.email=t@t", *args],
            check=True,
            capture_output=True,
        )

    git("init", "-q")
    git("add", deploy.SCRIPT, deploy.DISCORD_AGENT_SCRIPT)
    git("commit", "-qm", "init")


def test_discord_agent_command_pins_hash_and_validates_webhook(env):
    _init_git_with_scripts(env)
    webhook = "https://discord.com/api/webhooks/123456789/abcdef_TOKEN-1"
    cmd = deploy.discord_agent_command(webhook, slug="owner/repo", interval_minutes=10, node_name="office-pc01")
    expected_hash = hashlib.sha256(b"agent-script").hexdigest().upper()
    assert expected_hash in cmd
    assert webhook in cmd
    assert "-IntervalMinutes 10" in cmd
    assert "-NodeName 'office-pc01'" in cmd

    with pytest.raises(ValueError, match="Webhook"):
        deploy.discord_agent_command("https://example.com/evil", slug="owner/repo")

    with pytest.raises(ValueError, match="interval_minutes"):
        deploy.discord_agent_command(webhook, slug="owner/repo", interval_minutes=0)


def test_windows_command_with_discord_webhook(env):
    _init_git_with_scripts(env)
    key = env / "k.pub"
    key.write_text("ssh-ed25519 AAAA admin@linux\n")
    webhook = "https://discord.com/api/webhooks/123456789/abcdef_TOKEN-1"

    cmd = deploy.windows_command(
        key,
        slug="owner/repo",
        extra=["-DisableSleep", "-EnableRemoteDesktop"],
        discord_webhook=webhook,
        heartbeat_minutes=3,
    )
    assert hashlib.sha256(b"setup-script").hexdigest().upper() in cmd
    assert hashlib.sha256(b"agent-script").hexdigest().upper() in cmd
    assert "-EnableRemoteDesktop" in cmd
    assert "-IntervalMinutes 3" in cmd


def test_bot_config_and_authorization():
    with pytest.raises(ValueError, match="WINOPS_DISCORD_TOKEN"):
        discord_bot.BotConfig.from_env({})

    with pytest.raises(ValueError, match="WINOPS_DISCORD_ALLOWED_USERS"):
        discord_bot.BotConfig.from_env({"WINOPS_DISCORD_TOKEN": "tok"})

    cfg = discord_bot.BotConfig.from_env({
        "WINOPS_DISCORD_TOKEN": "tok",
        "WINOPS_DISCORD_ALLOWED_USERS": "111, 222",
        "WINOPS_DISCORD_CHANNEL_ID": "999",
        "WINOPS_DISCORD_RESTRICT_CHANNEL": "1",
        "WINOPS_DISCORD_POLL_SECONDS": "30",
    })
    assert cfg.allowed_users == frozenset({111, 222})
    assert cfg.channel_id == 999
    assert cfg.poll_seconds == 30
    assert discord_bot.is_authorized(111, 999, cfg) is True
    assert discord_bot.is_authorized(111, 888, cfg) is False
    assert discord_bot.is_authorized(333, 999, cfg) is False


def test_apply_and_decline_plan_from_discord(env):
    task_id = runner.execute(
        "service_manage",
        "lab",
        {"service_name": "Spooler", "service_action": "restart"},
        caller="discord:111",
        check=True,
    )
    applied_id = discord_bot.apply_confirmed_plan(task_id, caller="discord:111")
    applied = audit.get_task(applied_id)
    assert applied["parent_id"] == task_id
    assert applied["dry_run"] == 0
    assert applied["confirm_status"] == "confirmed"

    # Áp dụng lại cùng task_id phải bị từ chối
    with pytest.raises(runner.WinopsError):
        discord_bot.apply_confirmed_plan(task_id, caller="discord:111")

    # Test từ chối kế hoạch
    task_id2 = runner.execute(
        "service_manage",
        "lab",
        {"service_name": "Spooler", "service_action": "restart"},
        caller="discord:111",
        check=True,
    )
    assert discord_bot.decline_plan(task_id2) is True
    assert audit.get_task(task_id2)["confirm_status"] == "declined"


def test_build_rdp_info_and_status_change_detection(monkeypatch):
    monkeypatch.setattr(
        inventory,
        "tailscale_peers",
        lambda: {"lab-pc01.example.ts.net": {"online": True, "ip": "100.64.0.10"}},
    )
    info = discord_bot.build_rdp_info("lab-pc01", rdp_user="aiuser")
    assert info["status"] == "online"
    assert info["remmina_cmd"] == "remmina -c rdp://aiuser@lab-pc01.example.ts.net"

    prev: dict[str, str] = {}
    assert discord_bot.detect_status_changes(prev, [{"name": "pc1", "magicdns": "pc1.ts", "ip": "100.1.1.1", "status": "online"}]) == []
    changes = discord_bot.detect_status_changes(prev, [{"name": "pc1", "magicdns": "pc1.ts", "ip": "100.1.1.1", "status": "offline"}])
    assert len(changes) == 1
    assert changes[0]["old"] == "online" and changes[0]["new"] == "offline"
