import asyncio
import hashlib
import io
import json
import subprocess
import urllib.error

import pytest

from winops import client, deploy, discord_bot, protocol, store


@pytest.fixture(autouse=True)
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("WINOPS_DB", str(tmp_path / "winops.db"))
    monkeypatch.setenv("WINOPS_REPO_DIR", str(tmp_path))
    return tmp_path


def test_auto_register_case_insensitive_and_remove_node():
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

    # Gửi lại với chữ thường vẫn gộp đúng vào OFFICE-PC01, không bị tạo 2 dòng
    hb_lower = protocol.encode_message(
        protocol.PREFIX_HEARTBEAT,
        {"node": "office-pc01", "cpu_pct": 20.0, "rdp_enabled": True},
    )
    event2 = discord_bot.handle_agent_message(hb_lower)
    assert event2["node"]["is_new"] is False

    nodes = store.list_nodes()
    assert len(nodes) == 1
    assert nodes[0]["name"] == "OFFICE-PC01"
    assert nodes[0]["cpu_pct"] == 20.0

    assert store.remove_node("office-pc01") is True
    assert store.list_nodes() == []
    assert store.remove_node("office-pc01") is False


@pytest.mark.parametrize("target,action,params", [
    ("bad name!", "ping", {}),
    ("pc01", "unknown_action", {"cmd": "whoami"}),
    ("pc01", "shell", {"command": ""}),
    ("pc01", "shell", {"command": "whoami", "shell": "bash"}),
    ("pc01", "shell", {"command": "whoami", "timeout": 999}),
    ("pc01", "shell", {"command": "x" * 1500}),
    ("pc01", "service_status", {"service_name": "bad;whoami"}),
    ("pc01", "process_list", {"top": 999}),
    ("pc01", "process_list", {"top": "abc"}),
    ("pc01", "ping", {"extra": "nope"}),
])
def test_protocol_rejects_unsafe_input(target, action, params):
    with pytest.raises(protocol.ProtocolError):
        protocol.validate_command(target, action, params)


def test_protocol_validates_and_truncates_shell_command():
    target, action, params = protocol.validate_command(
        "PC01",
        "shell",
        {"command": "whoami && dir", "shell": "CMD", "cwd": "C:\\Users", "timeout": 45, "interactive": True},
    )
    assert target == "PC01"
    assert action == "shell"
    assert params == {
        "command": "whoami && dir",
        "shell": "cmd",
        "cwd": "C:\\Users",
        "timeout": 45,
        "interactive": True,
    }

    encoded = protocol.encode_message(
        protocol.PREFIX_RESULT,
        {
            "task_id": "sh01",
            "node": "PC01",
            "ok": True,
            "data": {
                "shell": "powershell",
                "cwd": "C:\\",
                "exit_code": 0,
                "stdout": "A" * 3000,
                "stderr": "B" * 1500,
                "timed_out": False,
                "truncated": False,
            },
        },
    )
    assert len(encoded) <= protocol.DISCORD_MAX_CONTENT
    decoded = protocol.decode_message(encoded)
    assert decoded is not None
    _, data = decoded
    assert data["data"]["exit_code"] == 0
    assert data["data"]["truncated"] is True
    assert "truncated" in data["data"]["stdout"]


def test_encode_message_truncates_safely_under_discord_limit():
    huge_procs = [{"name": f"process_with_very_long_name_{i}", "pid": i, "ram_mb": 512.5, "cpu_s": 99.1} for i in range(60)]
    encoded = protocol.encode_message(
        protocol.PREFIX_RESULT,
        {"task_id": "t123", "node": "PC01", "ok": True, "data": {"top": 60, "processes": huge_procs}},
    )
    assert len(encoded) <= protocol.DISCORD_MAX_CONTENT
    decoded = protocol.decode_message(encoded)
    assert decoded is not None
    prefix, data = decoded
    assert prefix == protocol.PREFIX_RESULT
    assert data["task_id"] == "t123"
    assert data["data"]["truncated"] is True


def test_task_lifecycle_and_broadcast_aggregation():
    # Đơn máy
    task = store.create_task(caller="discord:111", target="PC01", action="ping", status="sent")
    msg = protocol.encode_message(
        protocol.PREFIX_RESULT,
        {"task_id": task["task_id"], "node": "PC01", "ok": True, "data": {"pong": True}},
    )
    event = discord_bot.handle_agent_message(msg)
    assert event["task"]["status"] == "done"
    assert event["task"]["result_data"] == {"pong": True}

    # Đa máy (broadcast target='all') không bị ghi đè nhau
    bcast = store.create_task(caller="discord:111", target="all", action="ping", status="sent")
    for n in ("PC01", "PC02"):
        m = protocol.encode_message(
            protocol.PREFIX_RESULT,
            {"task_id": bcast["task_id"], "node": n, "ok": True, "data": {"pong": n}},
        )
        discord_bot.handle_agent_message(m)
    final = store.get_task(bcast["task_id"])
    assert final["status"] == "done"
    assert set(final["result_data"].keys()) == {"PC01", "PC02"}
    assert "PC01" in final["result_node"] and "PC02" in final["result_node"]


def test_rate_limit_retry_and_parallel_dispatch(monkeypatch, tmp_path):
    monkeypatch.setenv("WINOPS_DISCORD_TOKEN", "a.b.c")
    monkeypatch.setenv("WINOPS_DISCORD_CHANNEL_ID", "123456")
    monkeypatch.setenv("WINOPS_CMD_SIGNING_KEY", str(tmp_path / "test_cmd.pem"))

    calls = {"count": 0}

    class FakeResp:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            return b'{"id": "1"}'

    def fake_urlopen(req, timeout=15):
        calls["count"] += 1
        body = json.loads(req.data.decode("utf-8"))
        _, cmd_payload = protocol.decode_message(body["content"])
        if calls["count"] == 1:
            fp = io.BytesIO(b'{"retry_after": 0.05}')
            raise urllib.error.HTTPError(req.full_url, 429, "Too Many Requests", {}, fp)
        # Giả lập Windows Agent trả kết quả ngay vào SQLite
        store.complete_task(
            cmd_payload["task_id"],
            node=cmd_payload["target"],
            ok=True,
            data={"pong": cmd_payload["target"]},
        )
        return FakeResp()

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    results = client.dispatch_many_and_wait(
        caller="cli:test",
        targets=["PC01", "PC02", "PC03"],
        action="ping",
        timeout_sec=5,
    )
    assert [r["target"] for r in results] == ["PC01", "PC02", "PC03"]
    assert all(r["status"] == "done" for r in results)
    assert calls["count"] >= 4  # Có ít nhất 1 lần retry HTTP 429


def test_bot_config_and_authorization():
    with pytest.raises(ValueError, match="WINOPS_DISCORD_TOKEN"):
        discord_bot.BotConfig.from_env({})

    cfg = discord_bot.BotConfig.from_env({
        "WINOPS_DISCORD_TOKEN": "a.b.c",
        "WINOPS_DISCORD_CHANNEL_ID": "999",
        "WINOPS_DISCORD_ALLOWED_USERS": "111, 222",
        "WINOPS_DISCORD_RESTRICT_CHANNEL": "1",
        "WINOPS_DISCORD_CLEAN_MESSAGES": "0",
    })
    assert cfg.clean_messages is False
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
        enable_rdp=True,
    )
    assert "i.ps1" in short_cmd and "-c 123456" in short_cmd and "-rdp" in short_cmd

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

    assert {
        "run_shell",
        "list_nodes",
        "ping_node",
        "check_health",
        "check_all_nodes",
        "get_system_info",
        "get_processes",
        "check_service",
        "restart_service",
        "get_rdp_info",
        "get_task_result",
        "screenshot",
        "computer_use",
        "read_file",
        "write_file",
        "list_dir",
        "grep_search",
        "get_event_logs",
        "chrome_devtools",
        "linux_input",
        "self_update_agent",
        "power_control",
        "kill_process",
        "download_file",
    }.issubset(asyncio.run(names()))


def test_command_signing_roundtrip(monkeypatch, tmp_path):
    from winops import protocol, signing

    monkeypatch.setenv("WINOPS_CMD_SIGNING_KEY", str(tmp_path / "cmd.pem"))
    content = protocol.encode_message(
        protocol.PREFIX_CMD,
        {"task_id": "t1", "target": "all", "action": "ping", "params": {}},
    )
    signed = signing.sign_command_content(content)
    xml = signing.public_key_xml()
    assert "\n" in signed
    assert signing.verify_command_content(signed, xml)
    assert not signing.verify_command_content(signed.replace("ping", "shell"), xml)
    assert not signing.verify_command_content(content, xml)  # thiếu chữ ký
