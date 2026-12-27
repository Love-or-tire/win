import asyncio
import hashlib
import subprocess

import pytest

from winops import deploy, discord_bot, protocol, store


@pytest.fixture(autouse=True)
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("WINOPS_DB", str(tmp_path / "winops.db"))
    monkeypatch.setenv("WINOPS_REPO_DIR", str(tmp_path))
    return tmp_path


def test_auto_register_and_list_nodes():
    hello = protocol.encode_message(
        protocol.PREFIX_HELLO,
        {
            "node": "OFFICE-PC01",
            "os": "Windows 11 Pro",
            "ip": "192.168.1.50",
            "cpu_pct": 12.5,
            "ram_pct": 45.0,
            "ram_used_gb": 7.2,
            "ram_total_gb": 16.0,
            "disk_used_pct": 60.0,
            "disk_free_gb": 100.0,
            "disk_total_gb": 250.0,
            "uptime": "1d 2h 3m",
            "rdp_enabled": True,
        },
    )
    event1 = discord_bot.handle_agent_message(hello)
    assert event1 is not None
    assert event1["kind"] == protocol.PREFIX_HELLO
    assert event1["node"]["is_new"] is True
    assert event1["node"]["online"] is True

    # Lần 2 không còn là máy mới
    event2 = discord_bot.handle_agent_message(hello)
    assert event2["node"]["is_new"] is False

    nodes = store.list_nodes()
    assert len(nodes) == 1
    assert nodes[0]["name"] == "OFFICE-PC01"
    assert nodes[0]["rdp_enabled"] is True


@pytest.mark.parametrize("target,action,params", [
    ("bad name!", "ping", {}),
    ("pc01", "exec_shell", {"cmd": "whoami"}),
    ("pc01", "service_status", {"service_name": "bad;whoami"}),
    ("pc01", "process_list", {"top": 999}),
    ("pc01", "ping", {"extra": "nope"}),
])
def test_protocol_rejects_unsafe_input(target, action, params):
    with pytest.raises(protocol.ProtocolError):
        protocol.validate_command(target, action, params)


def test_task_lifecycle_and_result_handling():
    task = store.create_task(caller="discord:111", target="PC01", action="ping", status="sent")
    msg = protocol.encode_message(
        protocol.PREFIX_RESULT,
        {"task_id": task["task_id"], "node": "PC01", "ok": True, "data": {"pong": True}},
    )
    event = discord_bot.handle_agent_message(msg)
    assert event["kind"] == protocol.PREFIX_RESULT
    assert event["task"]["status"] == "done"
    assert event["task"]["ok"] is True
    assert event["task"]["result_data"] == {"pong": True}


def test_bot_config_and_authorization():
    with pytest.raises(ValueError, match="WINOPS_DISCORD_TOKEN"):
        discord_bot.BotConfig.from_env({})

    cfg = discord_bot.BotConfig.from_env({
        "WINOPS_DISCORD_TOKEN": "a.b.c",
        "WINOPS_DISCORD_CHANNEL_ID": "999",
        "WINOPS_DISCORD_ALLOWED_USERS": "111, 222",
        "WINOPS_DISCORD_RESTRICT_CHANNEL": "1",
    })
    assert discord_bot.is_authorized(111, 999, cfg) is True
    assert discord_bot.is_authorized(111, 888, cfg) is False
    assert discord_bot.is_authorized(333, 999, cfg) is False


def test_windows_install_command_pins_commit_and_hash(env):
    (env / "scripts").mkdir()
    (env / deploy.AGENT_SCRIPT).write_bytes(b"agent-code")

    def git(*args):
        subprocess.run(
            ["git", "-C", str(env), "-c", "user.name=t", "-c", "user.email=t@t", *args],
            check=True,
            capture_output=True,
        )

    git("init", "-q")
    git("add", deploy.AGENT_SCRIPT)
    git("commit", "-qm", "init")

    short_cmd = deploy.windows_install_command(
        bot_token="abc.def.ghi",
        channel_id="123456",
        slug="owner/repo",
    )
    assert "i.ps1" in short_cmd and "-c 123456" in short_cmd

    cmd = deploy.windows_install_command(
        bot_token="abc.def.ghi",
        channel_id="123456",
        slug="owner/repo",
        poll_seconds=5,
        heartbeat_seconds=60,
        strict=True,
    )
    assert hashlib.sha256(b"agent-code").hexdigest().upper() in cmd
    assert "-c 123456" in cmd
    assert "/owner/repo/" in cmd

    (env / deploy.AGENT_SCRIPT).write_bytes(b"modified")
    with pytest.raises(ValueError, match="chưa commit"):
        deploy.windows_install_command(
            bot_token="abc.def.ghi", channel_id="123456", slug="owner/repo", strict=True
        )


def test_mcp_exposes_expected_tools():
    pytest.importorskip("fastmcp")
    from fastmcp import Client

    from winops.mcp_server import mcp

    async def names():
        async with Client(mcp) as client:
            return {tool.name for tool in await client.list_tools()}

    assert asyncio.run(names()) == {
        "list_nodes",
        "ping_node",
        "check_health",
        "get_system_info",
        "get_processes",
        "check_service",
        "get_rdp_info",
        "plan_service_restart",
        "get_task_result",
    }
