"""CLI `winops`."""

import getpass
import json
from pathlib import Path

import typer
from rich.console import Console
from rich.markup import escape
from rich.table import Table

from . import audit, deploy, inventory, runner

app = typer.Typer(no_args_is_help=True, help="Quản trị máy Windows qua Tailscale + Ansible.")
console = Console()


def caller() -> str:
    return f"cli:{getpass.getuser()}"


def fail(exc: Exception) -> None:
    console.print(f"[red]Lỗi:[/] {escape(str(exc))}")
    raise typer.Exit(2)


def table(title: str, columns: list[str], rows: list[list]) -> None:
    out = Table(title=title)
    for column in columns:
        out.add_column(column, overflow="fold")
    for row in rows:
        out.add_row(*[escape(str(cell)) for cell in row])  # output từ máy xa không được diễn giải markup
    console.print(out)


def show(task_id: str) -> dict:
    task = audit.get_task(task_id)
    if task["dry_run"]:
        mode = "XEM TRƯỚC (--check --diff)"
    else:
        mode = "ÁP DỤNG" if task["confirm_status"] == "confirmed" else "CHỈ ĐỌC"
    table(f"{task['playbook']} · {task['target']} · {mode} · task {task_id}",
          ["Host", "Kết quả", "Thay đổi", "Chi tiết"],
          [[r["host"], r["status"], r["changed"], "\n".join(r["detail"])] for r in runner.summarize(task)])
    for event in task["hosts"]:
        if diff := event["result"].get("diff"):
            console.print(f"{event['host']} · {event['step']} · diff:", markup=False)
            console.print(json.dumps(diff, indent=2, ensure_ascii=False), markup=False)
    if task["exit_code"] != 0:
        console.print(f"[red]ansible-playbook thoát mã {task['exit_code']}[/]")
        console.print((task["stderr"] or task["stdout"] or "")[-2000:], markup=False)
    return task


@app.command()
def nodes() -> None:
    """Liệt kê máy và trạng thái Tailscale."""
    try:
        rows = inventory.list_nodes()
    except (OSError, ValueError) as exc:
        fail(exc)
    table("Máy Windows", ["Tên", "MagicDNS", "IP Tailscale", "Nhóm", "Trạng thái"],
          [[n["name"], n["magicdns"], n["ip"], ", ".join(n["groups"]), n["status"]] for n in rows])


@app.command("win-command")
def win_command(
    pubkey: Path = typer.Option(Path.home() / ".ssh/winops.pub", help="File SSH public key"),
    repo: str = typer.Option(None, help="owner/ten trên GitHub (mặc định lấy từ git origin)"),
    disable_sleep: bool = typer.Option(False, "--disable-sleep"),
    remote_desktop: bool = typer.Option(False, "--remote-desktop", help="Bật RDP (Windows Pro)"),
    discord_webhook: str = typer.Option(None, "--discord-webhook", help="Cài kèm Windows Heartbeat Agent gửi vào Discord Webhook"),
    heartbeat_minutes: int = typer.Option(5, "--heartbeat-minutes", min=1, max=1440, help="Chu kỳ báo cáo Discord (phút)"),
) -> None:
    """In lệnh một dòng để dán vào PowerShell (Administrator) trên máy Windows."""
    extra = [flag for flag, on in (("-DisableSleep", disable_sleep),
                                   ("-EnableRemoteDesktop", remote_desktop)) if on]
    try:
        command = deploy.windows_command(
            pubkey, repo, extra, discord_webhook=discord_webhook, heartbeat_minutes=heartbeat_minutes
        )
    except (ValueError, OSError) as exc:
        fail(exc)
    typer.echo(command)  # không qua rich để lệnh không bị ngắt dòng


@app.command("discord-command")
def discord_command(
    webhook: str = typer.Option(..., "--webhook", help="Discord Webhook URL nhận báo cáo định kỳ"),
    interval: int = typer.Option(5, "--interval", min=1, max=1440, help="Chu kỳ gửi heartbeat (phút)"),
    node_name: str = typer.Option(None, "--node-name", help="Tên hiển thị của máy (mặc định COMPUTERNAME)"),
    repo: str = typer.Option(None, help="owner/ten trên GitHub (mặc định lấy từ git origin)"),
) -> None:
    """In lệnh một dòng cài Windows Heartbeat Agent chạy nền (không cửa sổ) gọi vào Discord."""
    try:
        command = deploy.discord_agent_command(webhook, repo, interval_minutes=interval, node_name=node_name)
    except (ValueError, OSError) as exc:
        fail(exc)
    typer.echo(command)


@app.command()
def add(
    name: str,
    group: str = typer.Option("office", "--group", "-g"),
    user: str = typer.Option(..., "--user", "-u", help="Tài khoản SSH trên máy Windows"),
) -> None:
    """Thêm máy đã vào Tailnet vào inventory.yml."""
    try:
        dns = deploy.add_node(name, group, user)
    except (ValueError, OSError) as exc:
        fail(exc)
    console.print(f"Đã thêm {name} ({dns}) vào nhóm {group}.", markup=False)
    console.print(f"Xác nhận host key: ssh -i ~/.ssh/winops {user}@{dns}", markup=False)


@app.command()
def run(
    playbook: str,
    group: str = typer.Option(..., "--group", "-g", help="Group hoặc host trong inventory"),
    var: list[str] = typer.Option([], "--var", "-e", help="key=value (chỉ biến trong allowlist)"),
    forks: int = typer.Option(5, min=1, max=50),
    timeout: int = typer.Option(120, min=1, max=3600, help="Timeout kết nối SSH (giây)"),
    max_runtime: int = typer.Option(1800, min=1, help="Giới hạn tổng thời gian chạy (giây)"),
    dry_run: bool = typer.Option(False, "--dry-run", help="Chỉ xem trước (--check --diff)"),
) -> None:
    """Chạy playbook. Tác vụ thay đổi hệ thống luôn xem trước rồi hỏi y/N."""
    if any("=" not in item for item in var):
        fail(ValueError("--var phải có dạng key=value"))
    variables = dict(item.split("=", 1) for item in var)
    try:
        clean = runner.validate(playbook, group, variables)
        mutating = runner.is_mutating(playbook, clean)
        task_id = runner.execute(playbook, group, clean, caller=caller(), check=dry_run or mutating,
                                 forks=forks, timeout=timeout, max_runtime=max_runtime)
        task = show(task_id)
        if mutating and not dry_run and task["exit_code"] == 0:
            applied = runner.apply(task_id, caller=caller(), max_runtime=max_runtime)
            if applied is None:
                console.print("Đã hủy, không thay đổi gì.")
                raise typer.Exit(1)
            task = show(applied)
    except (runner.WinopsError, OSError) as exc:
        fail(exc)
    raise typer.Exit(0 if task["exit_code"] == 0 else 1)


@app.command()
def apply(task_id: str, max_runtime: int = typer.Option(1800, min=1)) -> None:
    """Xem lại và áp dụng một kế hoạch (vd. do AI tạo qua MCP)."""
    try:
        runner.check_applicable(task_id)
        show(task_id)
        applied = runner.apply(task_id, caller=caller(), max_runtime=max_runtime)
    except (runner.WinopsError, OSError) as exc:
        fail(exc)
    if applied is None:
        console.print("Đã hủy, không thay đổi gì.")
        raise typer.Exit(1)
    raise typer.Exit(0 if show(applied)["exit_code"] == 0 else 1)


@app.command()
def history(
    limit: int = typer.Option(20, min=1),
    task: str = typer.Option(None, "--task", help="Xem toàn bộ log của một task (JSON)"),
) -> None:
    """Lịch sử thực thi (SQLite)."""
    if task:
        record = audit.get_task(task)
        if record is None:
            fail(ValueError(f"Không có task {task}"))
        console.print_json(json.dumps(record, ensure_ascii=False))
        return
    table("Lịch sử", ["Task", "UTC", "Người gọi", "Playbook", "Đích", "Dry-run", "Xác nhận", "Mã"],
          [[r["task_id"], r["created_utc"], r["caller"], r["playbook"], r["target"],
            "có" if r["dry_run"] else "không", r["confirm_status"], r["exit_code"]]
           for r in audit.history(limit)])


if __name__ == "__main__":
    app()
