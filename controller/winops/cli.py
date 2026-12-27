"""CLI `winops` thuần Discord + MCP: xem danh sách máy, gửi lệnh trực tiếp và giao diện tích chọn máy."""

from __future__ import annotations

import curses
import getpass
import json
import os
import sys

import typer
from rich.console import Console
from rich.markup import escape
from rich.table import Table

from . import client, deploy, discord_bot, mcp_server, protocol, store

app = typer.Typer(no_args_is_help=True, help="Quản trị máy Windows từ Linux & AI (MCP) qua Discord.")
console = Console()

ACTIONS_MENU = [
    ("screen", "Xem & điều khiển màn hình Windows (mở Remmina / Computer Use)"),
    ("ping", "Ping kiểm tra phản hồi"),
    ("health_check", "Đo CPU / RAM / Disk / Uptime"),
    ("system_info", "Xem thông tin OS / phần cứng / IP"),
    ("process_list", "Xem top tiến trình tốn RAM/CPU"),
    ("rdp_info", "Kiểm tra trạng thái Remote Desktop (RDP)"),
    ("service_status", "Xem trạng thái một dịch vụ Windows"),
    ("service_restart", "Khởi động lại một dịch vụ (trong allowlist)"),
]


def caller() -> str:
    return f"cli:{getpass.getuser()}"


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


def _print_task_result(task: dict) -> None:
    color = "green" if task["status"] == "done" else "red"
    console.print(
        f"[{color}]Task {task['task_id']}[/] · máy=[bold]{escape(task['target'])}[/] · "
        f"lệnh=[cyan]{escape(task['action'])}[/] · trạng thái=[bold]{escape(task['status'])}[/]"
    )
    if task.get("error"):
        console.print(f"  [red]Lỗi:[/] {escape(str(task['error']))}")
    elif task.get("result_data") is not None:
        console.print_json(json.dumps(task["result_data"], ensure_ascii=False))


def _curses_select_nodes(nodes: list[dict]) -> list[str]:
    """Giao diện tích chọn nhiều máy trên terminal bằng mũi tên + Space + Enter."""
    selected: set[int] = set()
    cursor = 0

    def _draw(stdscr):
        nonlocal cursor
        curses.curs_set(0)
        while True:
            stdscr.erase()
            h, w = stdscr.getmaxyx()
            header = "WinOps CLI — Tích chọn máy Windows (↑/↓ di chuyển | Space chọn | a chọn tất cả | Enter xác nhận | q thoát)"
            stdscr.addnstr(0, 0, header, max(1, w - 1), curses.A_BOLD)
            for idx, n in enumerate(nodes):
                if idx + 2 >= h - 1:
                    break
                mark = "[x]" if idx in selected else "[ ]"
                status = "ONLINE " if n["online"] else "OFFLINE"
                line = f" {mark} {n['name']:<20} {status}  CPU:{n['cpu_pct']:>5}%  RAM:{n['ram_pct']:>5}%  IP:{n['local_ip'] or 'N/A'}"
                attr = curses.A_REVERSE if idx == cursor else curses.A_NORMAL
                stdscr.addnstr(idx + 2, 0, line, max(1, w - 1), attr)
            stdscr.addnstr(min(len(nodes) + 3, h - 1), 0, f"Đã chọn: {len(selected)}/{len(nodes)} máy", max(1, w - 1))
            stdscr.refresh()
            ch = stdscr.getch()
            if ch in (ord("q"), 27):
                return []
            if ch in (curses.KEY_UP, ord("k")):
                cursor = (cursor - 1) % len(nodes)
            elif ch in (curses.KEY_DOWN, ord("j")):
                cursor = (cursor + 1) % len(nodes)
            elif ch == ord(" "):
                if cursor in selected:
                    selected.remove(cursor)
                else:
                    selected.add(cursor)
            elif ch == ord("a"):
                if len(selected) == len(nodes):
                    selected.clear()
                else:
                    selected.update(range(len(nodes)))
            elif ch in (10, 13, curses.KEY_ENTER):
                if not selected:
                    selected.add(cursor)
                return [nodes[i]["name"] for i in sorted(selected)]

    return curses.wrapper(_draw)


@app.command()
def nodes() -> None:
    """Liệt kê tất cả máy Windows đã tự động báo danh trên Discord."""
    rows = store.list_nodes()
    if not rows:
        console.print("[yellow]Chưa có máy Windows nào báo danh trên Discord.[/] Dùng `winops install-cmd` để lấy lệnh cài 1 dòng.")
        return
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


@app.command()
def send(
    target: str = typer.Argument(..., help="Tên máy Windows (hoặc 'all')"),
    action: str = typer.Argument(..., help="ping | health_check | system_info | process_list | service_status | service_restart | rdp_info"),
    service: str = typer.Option(None, "--service", "-s", help="Tên dịch vụ Windows (cho service_status / service_restart)"),
    top: int = typer.Option(10, "--top", min=1, max=25, help="Số tiến trình (cho process_list)"),
    timeout: int = typer.Option(25, "--timeout", min=5, max=60, help="Thời gian chờ phản hồi (giây)"),
) -> None:
    """Gửi lệnh điều khiển trực tiếp từ terminal Linux xuống máy Windows qua Discord."""
    params = {}
    if action in ("service_status", "service_restart"):
        if not service:
            fail(ValueError("Cần truyền --service <tên_dịch_vụ>"))
        params["service_name"] = service
    elif action == "process_list":
        params["top"] = top

    allow_mutating = False
    if protocol.is_mutating(action):
        if not typer.confirm(f"Xác nhận chạy '{action}' ({params}) trên '{target}'?"):
            console.print("Đã hủy.")
            raise typer.Exit(1)
        allow_mutating = True

    try:
        with console.status(f"Đang gửi lệnh [cyan]{action}[/] tới [bold]{target}[/] qua Discord..."):
            task = client.dispatch_and_wait(
                caller=caller(),
                target=target,
                action=action,
                params=params,
                timeout_sec=timeout,
                allow_mutating=allow_mutating,
            )
    except (protocol.ProtocolError, RuntimeError, ValueError) as exc:
        fail(exc)
    _print_task_result(task)
    raise typer.Exit(0 if task["status"] == "done" else 1)


def _open_rdp_window(target: str, user: str | None = None, *, ask_live: bool = True) -> bool:
    """Lấy IP máy Windows qua Discord (hoặc cache SQLite) và mở thẳng cửa sổ Remmina trên Linux."""
    import shutil
    import subprocess

    ip = ""
    enabled = True
    if ask_live:
        try:
            with console.status(f"Đang hỏi thông tin màn hình RDP từ [bold]{target}[/] qua Discord..."):
                task = client.dispatch_and_wait(caller=caller(), target=target, action="rdp_info")
            if task["status"] == "done" and isinstance(task.get("result_data"), dict):
                info = task["result_data"]
                ip = str(info.get("ip") or "")
                enabled = bool(info.get("rdp_enabled"))
        except (protocol.ProtocolError, RuntimeError, ValueError) as exc:
            console.print(f"[yellow]Không hỏi trực tiếp được qua Discord ({escape(str(exc))}), thử dùng IP lưu gần nhất...[/]")

    if not ip:
        cached = store.get_node(target)
        if cached and cached.get("local_ip") and cached["local_ip"] != "N/A":
            ip = cached["local_ip"]
            enabled = bool(cached.get("rdp_enabled", True))

    if not ip or ip == "N/A":
        console.print(f"[red]Không tìm thấy IP của máy {escape(target)}.[/]")
        return False

    console.print(f"Máy: [bold]{escape(target)}[/] · IP: [cyan]{escape(ip)}[/] · RDP: {'[green]BẬT[/]' if enabled else '[red]TẮT[/]'}")
    if not enabled:
        console.print("[yellow]RDP đang tắt trên máy Windows.[/] Cài lại với cờ `-rdp` (Windows Pro) hoặc bật trong Settings → Remote Desktop.")
        return False

    uri = f"rdp://{user}@{ip}" if user else f"rdp://{ip}"
    remmina = shutil.which("remmina")
    xfreerdp = shutil.which("xfreerdp")
    if remmina:
        subprocess.Popen([remmina, "-c", uri], start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        console.print(f"[green]Đã mở màn hình {escape(target)} bằng Remmina[/] (`remmina -c {escape(uri)}`).")
        return True
    if xfreerdp:
        cmd = [xfreerdp, f"/v:{ip}", "/dynamic-resolution", "+clipboard"]
        if user:
            cmd.append(f"/u:{user}")
        subprocess.Popen(cmd, start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        console.print(f"[green]Đã mở màn hình {escape(target)} bằng xfreerdp[/] (`/v:{escape(ip)}`).")
        return True

    console.print(f"[yellow]Chưa có Remmina/xfreerdp trên Linux.[/] Cài: `sudo apt install -y remmina remmina-plugin-rdp`, rồi chạy: `remmina -c {escape(uri)}`")
    return False


@app.command()
def ui() -> None:
    """Mở giao diện CLI tương tác để tích chọn 1 hoặc nhiều máy Windows và điều khiển / xem màn hình."""
    rows = store.list_nodes()
    if not rows:
        console.print("[yellow]Chưa có máy Windows nào báo danh trên Discord.[/] Cài trên Windows bằng `winops install-cmd` trước.")
        return

    if sys.stdin.isatty() and sys.stdout.isatty():
        chosen = _curses_select_nodes(rows)
    else:
        nodes()
        console.print("Cần terminal tương tác (TTY) để tích chọn máy.")
        return

    if not chosen:
        console.print("Đã thoát.")
        return

    console.print(f"\nMáy đã chọn: [bold cyan]{', '.join(chosen)}[/]")
    table("Chọn hành động", ["Số", "Action", "Mô tả"], [[i + 1, a, d] for i, (a, d) in enumerate(ACTIONS_MENU)])
    pick = typer.prompt(f"Nhập số hành động (1..{len(ACTIONS_MENU)})", type=int)
    if not (1 <= pick <= len(ACTIONS_MENU)):
        fail(ValueError("Lựa chọn không hợp lệ."))
    action = ACTIONS_MENU[pick - 1][0]

    if action == "screen":
        rdp_user = typer.prompt("Tài khoản đăng nhập Windows (để trống để tự nhập trên cửa sổ Remmina)", default="")
        for node_name in chosen:
            _open_rdp_window(node_name, user=rdp_user or None)
        return

    params = {}
    if action in ("service_status", "service_restart"):
        params["service_name"] = typer.prompt("Nhập tên dịch vụ Windows (vd: Spooler, wuauserv, TermService)")
    elif action == "process_list":
        params["top"] = typer.prompt("Số tiến trình muốn xem (1..25)", default=10, type=int)

    allow_mutating = False
    if protocol.is_mutating(action):
        if not typer.confirm(f"Xác nhận chạy '{action}' trên {len(chosen)} máy ({', '.join(chosen)})?"):
            console.print("Đã hủy.")
            return
        allow_mutating = True

    for node_name in chosen:
        try:
            with console.status(f"Đang gửi [cyan]{action}[/] → [bold]{node_name}[/]..."):
                task = client.dispatch_and_wait(
                    caller=caller(),
                    target=node_name,
                    action=action,
                    params=params,
                    allow_mutating=allow_mutating,
                )
            _print_task_result(task)
        except (protocol.ProtocolError, RuntimeError, ValueError) as exc:
            console.print(f"[red]Lỗi trên {escape(node_name)}:[/] {escape(str(exc))}")


@app.command()
def screen(
    target: str = typer.Argument(..., help="Tên máy Windows cần xem màn hình"),
    user: str = typer.Option(None, "--user", "-u", help="Tài khoản đăng nhập Windows (tùy chọn)"),
    cached: bool = typer.Option(False, "--cached", help="Dùng ngay IP đã lưu gần nhất (không chờ hỏi lại qua Discord)"),
) -> None:
    """Mở thẳng cửa sổ xem & điều khiển màn hình máy Windows (Remmina / Computer Use)."""
    ok = _open_rdp_window(target, user=user, ask_live=not cached)
    raise typer.Exit(0 if ok else 1)


@app.command()
def rdp(
    target: str = typer.Argument(..., help="Tên máy Windows cần mở phiên Computer Use (RDP)"),
    user: str = typer.Option(None, "--user", "-u", help="Tài khoản đăng nhập Windows (vd: aiuser)"),
    open_remmina: bool = typer.Option(True, "--open/--no-open", help="Tự mở cửa sổ Remmina ngay trên máy Linux (mặc định bật)"),
) -> None:
    """Kiểm tra trạng thái RDP (Computer Use) qua Discord và mở kết nối Remmina từ Linux."""
    if open_remmina:
        ok = _open_rdp_window(target, user=user, ask_live=True)
        raise typer.Exit(0 if ok else 1)
    try:
        with console.status(f"Đang hỏi thông tin RDP từ [bold]{target}[/] qua Discord..."):
            task = client.dispatch_and_wait(caller=caller(), target=target, action="rdp_info")
    except (protocol.ProtocolError, RuntimeError, ValueError) as exc:
        fail(exc)
    _print_task_result(task)
    raise typer.Exit(0 if task["status"] == "done" else 1)


@app.command("install-cmd")
def install_cmd(
    token: str = typer.Option(None, "--token", help="Discord Bot Token (mặc định đọc .env / WINOPS_DISCORD_TOKEN)"),
    channel_id: str = typer.Option(None, "--channel-id", help="Discord Channel ID (mặc định đọc .env / WINOPS_DISCORD_CHANNEL_ID)"),
    repo: str = typer.Option(None, "--repo", help="owner/ten trên GitHub (mặc định lấy từ git origin)"),
    poll_seconds: int = typer.Option(5, "--poll-seconds", min=3, max=300),
    heartbeat_seconds: int = typer.Option(60, "--heartbeat-seconds", min=15, max=3600),
    node_name: str = typer.Option(None, "--node-name", help="Tên máy tùy chỉnh (mặc định lấy COMPUTERNAME)"),
    enable_rdp: bool = typer.Option(True, "--rdp/--no-rdp", help="Bật sẵn Remote Desktop (Computer Use, Windows Pro)"),
    strict: bool = typer.Option(False, "--strict", help="Dùng bản đầy đủ có kiểm tra SHA256 theo commit"),
) -> None:
    """Sinh 1 dòng lệnh PowerShell cài đặt Windows Agent chạy nền (không cửa sổ đen), tự báo danh lên Discord."""
    client.load_dotenv_if_present()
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
            enable_rdp=enable_rdp,
            strict=strict,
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
    client.load_dotenv_if_present()
    discord_bot.main()


@app.command()
def mcp() -> None:
    """Chạy MCP Server (`winops-mcp`) trên stdio cho AI."""
    client.load_dotenv_if_present()
    mcp_server.main()


if __name__ == "__main__":
    app()
