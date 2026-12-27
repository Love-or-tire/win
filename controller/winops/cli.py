"""CLI `winops` gọn nhẹ thuần Discord + MCP."""

from __future__ import annotations

import json
import os

import typer
from rich.console import Console
from rich.markup import escape
from rich.table import Table

from . import deploy, discord_bot, mcp_server, store

app = typer.Typer(no_args_is_help=True, help="Quản trị máy Windows qua Discord + MCP (không cần Tailscale/Ansible).")
console = Console()


def fail(exc: Exception) -> None:
    console.print(f"[red]Lỗi:[/] {escape(str(exc))}")
    raise typer.Exit(2)


def table(title: str, columns: list[str], rows: list[list]) -> None:
    out = Table(title=title)
    for col in columns:
        out.add_column(col, overflow="fold")
    for row in rows:
        out.add_row(*[escape(str(cell)) for cell in row])
    console.print(out)


@app.command()
def nodes() -> None:
    """Liệt kê tất cả máy Windows đã tự động báo danh trên Discord."""
    rows = store.list_nodes()
    table(
        "Máy Windows (tự động đăng ký qua Discord)",
        ["Tên máy", "Trạng thái", "CPU", "RAM", "Disk C:", "IP cục bộ", "Uptime", "RDP"],
        [
            [
                n["name"],
                f"{n['status']} ({n['last_seen_ago_sec']}s trước)",
                f"{n['cpu_pct']}%",
                f"{n['ram_used_gb']}/{n['ram_total_gb']} GB ({n['ram_pct']}%)",
                f"{n['disk_used_pct']}%",
                n["local_ip"] or "N/A",
                n["uptime"] or "N/A",
                "Bật" if n["rdp_enabled"] else "Tắt",
            ]
            for n in rows
        ],
    )


@app.command("install-cmd")
def install_cmd(
    token: str = typer.Option(None, "--token", help="Discord Bot Token (mặc định đọc WINOPS_DISCORD_TOKEN)"),
    channel_id: str = typer.Option(None, "--channel-id", help="Discord Channel ID (mặc định đọc WINOPS_DISCORD_CHANNEL_ID)"),
    repo: str = typer.Option(None, "--repo", help="owner/ten trên GitHub (mặc định lấy từ git origin)"),
    poll_seconds: int = typer.Option(5, "--poll-seconds", min=3, max=300),
    heartbeat_seconds: int = typer.Option(60, "--heartbeat-seconds", min=15, max=3600),
    node_name: str = typer.Option(None, "--node-name", help="Tên máy tùy chỉnh (mặc định lấy COMPUTERNAME)"),
) -> None:
    """Sinh 1 dòng lệnh PowerShell cài đặt Windows Agent chạy nền (không cửa sổ đen), tự báo danh lên Discord."""
    bot_token = token or os.environ.get("WINOPS_DISCORD_TOKEN") or ""
    chan = channel_id or os.environ.get("WINOPS_DISCORD_CHANNEL_ID") or ""
    try:
        cmd = deploy.windows_install_command(
            bot_token=bot_token,
            channel_id=chan,
            slug=repo,
            poll_seconds=poll_seconds,
            heartbeat_seconds=heartbeat_seconds,
            node_name=node_name,
        )
    except (ValueError, OSError) as exc:
        fail(exc)
    typer.echo(cmd)


@app.command()
def history(
    limit: int = typer.Option(20, min=1),
    task: str = typer.Option(None, "--task", help="Xem toàn bộ JSON của một task"),
) -> None:
    """Lịch sử tác vụ (SQLite)."""
    if task:
        record = store.get_task(task)
        if record is None:
            fail(ValueError(f"Không có task {task}"))
        console.print_json(json.dumps(record, ensure_ascii=False))
        return
    table(
        "Lịch sử tác vụ",
        ["Task", "UTC", "Người gọi", "Đích", "Action", "Trạng thái", "Máy phản hồi"],
        [
            [r["task_id"], r["created_utc"], r["caller"], r["target"], r["action"], r["status"], r["result_node"] or ""]
            for r in store.list_tasks(limit)
        ],
    )


@app.command()
def bot() -> None:
    """Chạy Discord Bot (`winops-discord`)."""
    discord_bot.main()


@app.command()
def mcp() -> None:
    """Chạy MCP Server (`winops-mcp`) trên stdio cho AI."""
    mcp_server.main()


if __name__ == "__main__":
    app()
