"""CLI `winops` thuần Discord + MCP: dashboard TUI màu trực tiếp, điều khiển song song đa máy & mở Remmina."""

from __future__ import annotations

import curses
import getpass
import json
import logging
import os
import shutil
import subprocess
import sys
import threading

import typer
from rich.console import Console
from rich.markup import escape
from rich.table import Table

from . import client, deploy, discord_bot, mcp_server, protocol, store

app = typer.Typer(no_args_is_help=True, help="Quản trị máy Windows từ Linux & AI (MCP) qua Discord.")
console = Console()

ACTIONS_MENU = [
    ("shell", "Chạy lệnh PowerShell / CMD hoặc mở app GUI (Remote Control)"),
    ("screen", "Xem & điều khiển màn hình Windows (mở Remmina / Computer Use)"),
    ("ping", "Ping kiểm tra phản hồi"),
    ("health_check", "Đo CPU / RAM / Disk / Uptime"),
    ("system_info", "Xem thông tin OS / phần cứng / IP"),
    ("process_list", "Xem top tiến trình tốn RAM/CPU"),
    ("rdp_info", "Kiểm tra trạng thái Remote Desktop (RDP)"),
    ("service_status", "Xem trạng thái một dịch vụ Windows"),
    ("service_restart", "Khởi động lại một dịch vụ Windows"),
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


def _print_shell_output(data: dict) -> None:
    exit_code = data.get("exit_code")
    ec_color = "green" if exit_code == 0 else "red"
    flags = []
    if data.get("shell"):
        flags.append(str(data["shell"]))
    if data.get("cwd"):
        flags.append(str(data["cwd"]))
    if data.get("timed_out"):
        flags.append("TIMEOUT")
    if data.get("truncated"):
        flags.append("TRUNCATED")
    meta = f" ({' · '.join(flags)})" if flags else ""
    console.print(f"  [{ec_color}]exit={exit_code}[/]{escape(meta)}")
    stdout = data.get("stdout") or ""
    stderr = data.get("stderr") or ""
    if stdout:
        typer.echo(stdout)
    if stderr:
        console.print(f"[red]{escape(stderr)}[/]")
    if not stdout and not stderr:
        console.print("  [dim](không có output)[/]")


def _print_task_result(task: dict) -> None:
    color = "green" if task["status"] == "done" else ("yellow" if task["status"] == "partial_failed" else "red")
    console.print(
        f"[{color}]Task {task['task_id']}[/] · máy=[bold]{escape(task['target'])}[/] · "
        f"lệnh=[cyan]{escape(task['action'])}[/] · trạng thái=[bold]{escape(task['status'])}[/]"
    )
    if task.get("error"):
        console.print(f"  [red]Lỗi:[/] {escape(str(task['error']))}")
    res = task.get("result_data")
    if res is not None:
        if task["action"] == "shell" and isinstance(res, dict):
            if "exit_code" in res:
                _print_shell_output(res)
                return
            if str(task.get("target", "")).lower() == "all":
                for node_name, node_res in sorted(res.items()):
                    console.print(f"\n[bold cyan]── {escape(node_name)} ──[/]")
                    if isinstance(node_res, dict) and node_res.get("error"):
                        console.print(f"  [red]Lỗi:[/] {escape(str(node_res['error']))}")
                    if isinstance(node_res, dict) and isinstance(node_res.get("data"), dict):
                        _print_shell_output(node_res["data"])
                return
        console.print_json(json.dumps(res, ensure_ascii=False))


def _safe_addstr(stdscr, y: int, x: int, text: str, attr: int = 0) -> None:
    """Vẽ chuỗi an toàn không bao giờ văng curses.error khi terminal bị thu nhỏ."""
    try:
        h, w = stdscr.getmaxyx()
        if y < 0 or y >= h or x < 0 or x >= w:
            return
        max_len = w - x - 1
        if max_len <= 0:
            return
        stdscr.addnstr(y, x, text, max_len, attr)
    except curses.error:
        pass


def _init_colors() -> dict[str, int]:
    palette = {"normal": curses.A_NORMAL, "online": curses.A_BOLD, "offline": curses.A_DIM, "warn": curses.A_BOLD, "header": curses.A_BOLD}
    if curses.has_colors():
        try:
            curses.start_color()
            curses.use_default_colors()
            curses.init_pair(1, curses.COLOR_GREEN, -1)
            curses.init_pair(2, curses.COLOR_RED, -1)
            curses.init_pair(3, curses.COLOR_YELLOW, -1)
            curses.init_pair(4, curses.COLOR_CYAN, -1)
            palette["online"] = curses.color_pair(1) | curses.A_BOLD
            palette["offline"] = curses.color_pair(2)
            palette["warn"] = curses.color_pair(3) | curses.A_BOLD
            palette["header"] = curses.color_pair(4) | curses.A_BOLD
        except curses.error:
            pass
    return palette


def _curses_select_nodes(nodes: list[dict]) -> list[str]:
    """Giao diện tích chọn nhiều máy trên terminal bằng ↑/↓ + Tab/Space + a + Enter/?."""
    selected: set[int] = set()
    cursor = 0
    slash_pending = False

    def _draw(stdscr):
        nonlocal cursor, slash_pending
        curses.curs_set(0)
        colors = _init_colors()
        while True:
            stdscr.erase()
            header = "WinOps CLI — Tích chọn máy (↑/↓ di chuyển | Tab/Space tích | a hoặc /a tất cả | Enter/? chạy | q thoát)"
            _safe_addstr(stdscr, 0, 0, header, colors["header"])
            for idx, n in enumerate(nodes):
                mark = "[x]" if idx in selected else "[ ]"
                status = "ONLINE " if n["online"] else "OFFLINE"
                line = f" {mark} {n['name']:<20} {status}  CPU:{n['cpu_pct']:>5}%  RAM:{n['ram_pct']:>5}%  IP:{n['local_ip'] or 'N/A'}"
                base_attr = colors["online"] if n["online"] else colors["offline"]
                if n["online"] and (n["cpu_pct"] >= 85 or n["ram_pct"] >= 85):
                    base_attr = colors["warn"]
                attr = (base_attr | curses.A_REVERSE) if idx == cursor else base_attr
                _safe_addstr(stdscr, idx + 2, 0, line, attr)
            _safe_addstr(stdscr, len(nodes) + 3, 0, f"Đã chọn: {len(selected)}/{len(nodes)} máy")
            stdscr.refresh()
            ch = stdscr.getch()
            if ch == ord("/"):
                slash_pending = True
                continue
            if ch in (ord("q"), 27):
                return []
            if ch in (curses.KEY_UP, ord("k")):
                cursor = (cursor - 1) % len(nodes)
            elif ch in (curses.KEY_DOWN, ord("j")):
                cursor = (cursor + 1) % len(nodes)
            elif ch in (ord(" "), 9):  # Space hoặc Tab
                if cursor in selected:
                    selected.remove(cursor)
                else:
                    selected.add(cursor)
            elif ch == ord("a"):
                if len(selected) == len(nodes):
                    selected.clear()
                else:
                    selected.update(range(len(nodes)))
            elif ch in (10, 13, curses.KEY_ENTER, ord("?")):
                if not selected:
                    selected.add(cursor)
                return [nodes[i]["name"] for i in sorted(selected)]
            slash_pending = False

    return curses.wrapper(_draw)


@app.command()
def nodes() -> None:
    """Liệt kê tất cả máy Windows đã tự động báo danh trên Discord."""
    rows = store.list_nodes()
    if not rows:
        console.print("[yellow]Chưa có máy Windows nào báo danh trên Discord.[/] Dùng `winops install-cmd` để lấy lệnh cài 1 dòng.")
        return
    def _short_os(n: dict) -> str:
        txt = (n.get("os_name") or "").replace("Microsoft Windows", "Win").replace("Enterprise", "Ent").replace("Evaluation", "Eval").replace("Windows", "Win")
        txt = " ".join(txt.split()).replace("Win ", "Win").strip()
        ver = n.get("os_version") or ""
        if ver:
            txt = f"{txt} ({ver})".strip()
        return txt[:24] or "N/A"

    def _short_seen(sec: int) -> str:
        if sec < 60:
            return f"{sec}s"
        if sec < 3600:
            return f"{sec // 60}m"
        return f"{sec // 3600}h"

    def _short_user(n: dict) -> str:
        u = n.get("user") or ""
        if not u:
            return "N/A"
        d = n.get("domain") or ""
        return (f"{d}\\{u}" if d else u)[:30]

    table(
        "Máy Windows (tự động đăng ký qua Discord)",
        ["Tên máy", "Trạng thái", "OS", "User", "IP", "CPU", "RAM", "Disk", "Uptime", "RDP"],
        [
            [
                n["name"],
                f"{n['status']} {_short_seen(n['last_seen_ago_sec'])}",
                _short_os(n),
                _short_user(n),
                n["local_ip"] or "N/A",
                f"{n['cpu_pct']}%",
                f"{n['ram_used_gb']}/{n['ram_total_gb']}GB",
                f"{n['disk_used_pct']}%",
                n["uptime"] or "N/A",
                "Bật" if n["rdp_enabled"] else "Tắt",
            ]
            for n in rows
        ],
    )


@app.command()
def remove(
    name: str = typer.Argument(..., help="Tên máy Windows cần xóa khỏi danh sách"),
) -> None:
    """Xóa một máy Windows cũ khỏi cơ sở dữ liệu."""
    if store.remove_node(name):
        console.print(f"[green]Đã xóa máy {escape(name)} khỏi danh sách.[/]")
    else:
        fail(ValueError(f"Không tìm thấy máy {name!r}."))


@app.command()
def sh(
    target: str = typer.Argument(..., help="Tên máy Windows (hoặc 'all')"),
    command: str = typer.Argument(..., help="Lệnh PowerShell/CMD hoặc app GUI cần chạy (vd: google-chrome)"),
    use_cmd: bool = typer.Option(False, "--cmd", help="Chạy bằng cmd.exe thay vì PowerShell"),
    gui: bool = typer.Option(False, "--gui", "-g", help="Chạy trên màn hình Desktop của user đang đăng nhập (mở cửa sổ GUI)"),
    cwd: str = typer.Option(None, "--cwd", help="Thư mục làm việc trên máy Windows"),
    timeout: int = typer.Option(60, "--timeout", min=1, max=300, help="Thời gian timeout lệnh (giây)"),
) -> None:
    """Chạy nhanh một lệnh PowerShell/CMD hoặc mở app GUI từ xa trên máy Windows."""
    shell_type = "cmd" if use_cmd else "powershell"
    params: dict = {"command": command, "shell": shell_type, "timeout": timeout}
    if cwd:
        params["cwd"] = cwd
    if gui:
        params["interactive"] = True
    try:
        with console.status(f"Đang chạy [{shell_type}{'/GUI' if gui else ''}] trên [bold]{target}[/]..."):
            task = client.dispatch_and_wait(
                caller=caller(),
                target=target,
                action="shell",
                params=params,
                timeout_sec=min(timeout + 15, 315),
            )
    except (protocol.ProtocolError, RuntimeError, ValueError) as exc:
        fail(exc)
    _print_task_result(task)
    res = task.get("result_data")
    if task["status"] != "done":
        raise typer.Exit(1)
    if isinstance(res, dict) and "exit_code" in res and res["exit_code"] != 0:
        raise typer.Exit(1)


@app.command()
def shell(
    target: str = typer.Argument(..., help="Tên máy Windows (hoặc 'all')"),
    command: str = typer.Argument(None, help="Lệnh cần chạy (bỏ trống để mở phiên shell tương tác liên tục)"),
    use_cmd: bool = typer.Option(False, "--cmd", help="Mặc định dùng cmd.exe thay vì PowerShell"),
    gui: bool = typer.Option(False, "--gui", "-g", help="Mặc định chạy trên màn hình Desktop của user"),
    cwd: str = typer.Option(None, "--cwd", help="Thư mục làm việc ban đầu"),
    timeout: int = typer.Option(60, "--timeout", min=1, max=300, help="Thời gian timeout mỗi lệnh (giây)"),
) -> None:
    """Mở phiên remote shell tương tác tới máy Windows (hoặc chạy 1 lệnh nếu truyền kèm command)."""
    if command:
        sh(target=target, command=command, use_cmd=use_cmd, gui=gui, cwd=cwd, timeout=timeout)
        return

    shell_type = "cmd" if use_cmd else "powershell"
    gui_mode = gui
    current_cwd = cwd
    console.print(
        f"[bold cyan]WinOps Remote Shell[/] → [bold]{escape(target)}[/] "
        f"(gõ `:cmd` / `:ps` đổi shell, `:gui` bật/tắt chế độ Desktop, `:cwd <đường_dẫn>`, `exit` thoát)"
    )
    while True:
        tag = ("CMD" if shell_type == "cmd" else "PS") + ("+GUI" if gui_mode else "")
        loc = f" {current_cwd}" if current_cwd else ""
        try:
            line = input(f"{target} ({tag}{loc})> ").strip()
        except (EOFError, KeyboardInterrupt):
            console.print("\nĐã đóng phiên remote shell.")
            return
        if not line:
            continue
        if line.lower() in ("exit", "quit", ":q"):
            console.print("Đã đóng phiên remote shell.")
            return
        if line == ":cmd":
            shell_type = "cmd"
            console.print("[cyan]Đã chuyển sang cmd.exe[/]")
            continue
        if line == ":ps":
            shell_type = "powershell"
            console.print("[cyan]Đã chuyển sang PowerShell[/]")
            continue
        if line == ":gui":
            gui_mode = not gui_mode
            console.print(f"[cyan]Chế độ Desktop GUI: {'BẬT' if gui_mode else 'TẮT'}[/]")
            continue
        if line.startswith(":cwd "):
            current_cwd = line[5:].strip() or None
            console.print(f"[cyan]Thư mục làm việc: {escape(current_cwd or '(mặc định)')}[/]")
            continue

        params: dict = {"command": line, "shell": shell_type, "timeout": timeout}
        if current_cwd:
            params["cwd"] = current_cwd
        if gui_mode:
            params["interactive"] = True
        try:
            with console.status(f"Đang thực thi trên [bold]{target}[/]..."):
                task = client.dispatch_and_wait(
                    caller=caller(),
                    target=target,
                    action="shell",
                    params=params,
                    timeout_sec=min(timeout + 15, 315),
                )
        except (protocol.ProtocolError, RuntimeError, ValueError) as exc:
            console.print(f"[red]Lỗi:[/] {escape(str(exc))}")
            continue
        _print_task_result(task)


@app.command()
def send(
    target: str = typer.Argument(..., help="Tên máy Windows (hoặc 'all')"),
    action: str = typer.Argument(..., help="shell | ping | health_check | system_info | process_list | service_status | service_restart | rdp_info | screenshot | computer_use | redteam"),
    command: str = typer.Option(None, "--cmd", "-c", help="Lệnh shell cần chạy (cho action 'shell')"),
    shell_type: str = typer.Option("powershell", "--shell", help="powershell hoặc cmd (cho action 'shell')"),
    cwd: str = typer.Option(None, "--cwd", help="Thư mục làm việc (cho action 'shell')"),
    service: str = typer.Option(None, "--service", "-s", help="Tên dịch vụ Windows (cho service_status / service_restart)"),
    top: int = typer.Option(10, "--top", min=1, max=25, help="Số tiến trình (cho process_list)"),
    timeout: int = typer.Option(30, "--timeout", min=5, max=300, help="Thời gian chờ phản hồi (giây)"),
    op: str = typer.Option(None, "--op", help="computer_use: screenshot|move|click|dblclick|rightclick|type|key|scroll"),
    x: int = typer.Option(None, "--x", help="Toạ độ X (move/click)"),
    y: int = typer.Option(None, "--y", help="Toạ độ Y (move/click)"),
    text: str = typer.Option(None, "--text", help="Văn bản cần gõ (op=type)"),
    key: str = typer.Option(None, "--key", help="Phím SendKeys, vd {ENTER} (op=key)"),
    delta: int = typer.Option(None, "--delta", help="Cuộn chuột (op=scroll)"),
    host: str = typer.Option(None, "--host", help="redteam port_scan: host đích"),
    name: str = typer.Option(None, "--name", help="redteam: tên (persistence/registry)"),
    value: str = typer.Option(None, "--value", help="redteam: giá trị (registry set)"),
    path: str = typer.Option(None, "--path", help="redteam: đường dẫn registry"),
    sub: str = typer.Option(None, "--sub", help="redteam: hành động phụ (get/set/add/remove)"),
    ports: str = typer.Option(None, "--ports", help="redteam port_scan: danh sách cổng, vd 22,80,445"),
    users: str = typer.Option(None, "--users", help="redteam spray: danh sách user, phân cách dấu phẩy"),
    passwords: str = typer.Option(None, "--passwords", help="redteam spray: danh sách mật khẩu, phân cách dấu phẩy"),
    delay: int = typer.Option(None, "--delay", help="redteam spray: delay ms giữa các lần thử"),
    user: str = typer.Option(None, "--user", help="redteam wmi_exec: username"),
    password: str = typer.Option(None, "--password", help="redteam wmi_exec: password"),
) -> None:
    """Gửi lệnh điều khiển trực tiếp từ terminal Linux xuống máy Windows qua Discord."""
    params: dict = {}
    if action == "shell":
        if not command:
            fail(ValueError("Cần truyền --cmd '<lệnh>' cho action 'shell'"))
        params["command"] = command
        params["shell"] = shell_type
        params["timeout"] = timeout
        if cwd:
            params["cwd"] = cwd
    elif action in ("service_status", "service_restart"):
        if not service:
            fail(ValueError("Cần truyền --service <tên_dịch_vụ>"))
        params["service_name"] = service
    elif action == "process_list":
        params["top"] = top
    elif action == "computer_use":
        params["op"] = (op or "screenshot").lower()
        if x is not None:
            params["x"] = x
        if y is not None:
            params["y"] = y
        if text is not None:
            params["text"] = text
        if key is not None:
            params["key"] = key
        if delta is not None:
            params["delta"] = delta
    elif action == "redteam":
        params["op"] = (op or "").strip().lower()
        for k, v in (("host", host), ("name", name), ("value", value), ("path", path), ("sub", sub), ("ports", ports), ("text", text), ("users", users), ("passwords", passwords), ("delay", delay), ("user", user), ("password", password)):
            if v is not None:
                params[k] = v

    try:
        with console.status(f"Đang gửi lệnh [cyan]{action}[/] tới [bold]{target}[/] qua Discord..."):
            task = client.dispatch_and_wait(
                caller=caller(),
                target=target,
                action=action,
                params=params,
                timeout_sec=min(timeout + 15, 315) if action == "shell" else timeout,
            )
    except (protocol.ProtocolError, RuntimeError, ValueError) as exc:
        fail(exc)
    _print_task_result(task)
    raise typer.Exit(0 if task["status"] == "done" else 1)


def _open_rdp_window(target: str, user: str | None = None, *, ask_live: bool = True) -> bool:
    """Lấy IP máy Windows qua Discord (hoặc cache SQLite) và mở thẳng cửa sổ Remmina trên Linux."""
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


def _execute_menu_action(chosen: list[str]) -> bool:
    """Hiển thị menu hành động và thực thi SONG SONG trên tất cả các máy đã tích chọn. Trả False nếu hủy."""
    console.print(f"Máy đã tích chọn ({len(chosen)}): [bold cyan]{', '.join(chosen)}[/]\n")
    table("Chọn hành động điều khiển", ["Số", "Action", "Mô tả"], [[i + 1, a, d] for i, (a, d) in enumerate(ACTIONS_MENU)])
    raw_pick = typer.prompt(f"Nhập số (1..{len(ACTIONS_MENU)}, hoặc 0 để quay lại)", default="0")
    if not raw_pick.isdigit() or int(raw_pick) == 0:
        return False
    pick = int(raw_pick)
    if not (1 <= pick <= len(ACTIONS_MENU)):
        console.print("[red]Lựa chọn không hợp lệ.[/]")
        return True

    action = ACTIONS_MENU[pick - 1][0]
    if action == "screen":
        rdp_user = typer.prompt("Tài khoản đăng nhập Windows (để trống để tự nhập trong Remmina)", default="")
        for node_name in chosen:
            _open_rdp_window(node_name, user=rdp_user or None)
        return True

    params: dict = {}
    wait_timeout = 25
    if action == "shell":
        cmd_text = typer.prompt("Nhập lệnh PowerShell/CMD cần chạy").strip()
        if not cmd_text:
            console.print("Đã hủy.")
            return False
        shell_pick = typer.prompt("Loại shell (powershell / cmd)", default="powershell").strip().lower()
        shell_timeout = typer.prompt("Timeout (giây, 1..300)", default=60, type=int)
        params = {"command": cmd_text, "shell": shell_pick, "timeout": shell_timeout}
        wait_timeout = min(shell_timeout + 15, 315)
    elif action in ("service_status", "service_restart"):
        params["service_name"] = typer.prompt("Tên dịch vụ Windows (vd: Spooler, wuauserv, TermService)")
    elif action == "process_list":
        params["top"] = typer.prompt("Số tiến trình muốn xem (1..25)", default=10, type=int)

    with console.status(f"Đang gửi song song [cyan]{action}[/] tới [bold]{len(chosen)}[/] máy ({', '.join(chosen)})..."):
        tasks = client.dispatch_many_and_wait(
            caller=caller(),
            targets=chosen,
            action=action,
            params=params,
            timeout_sec=wait_timeout,
        )
    for task in tasks:
        _print_task_result(task)
    return True


@app.command()
def ui() -> None:
    """Mở giao diện CLI tương tác để tích chọn 1 hoặc nhiều máy Windows và điều khiển song song."""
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
    _execute_menu_action(chosen)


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
    poll_seconds: int = typer.Option(3, "--poll-seconds", min=2, max=300),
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


@app.command("upbrain-config")
def upbrain_config(
    rdp: bool = typer.Option(True, "--rdp/--no-rdp"),
    unattended_uac: bool = typer.Option(True, "--unattended-uac/--no-unattended-uac"),
) -> None:
    """In nội dung agent-install.json cho UpBrain trên máy Windows (token + channel + public key)."""
    client.load_dotenv_if_present()
    from . import signing as signing_mod

    token = os.environ.get("WINOPS_DISCORD_TOKEN", "")
    chan = os.environ.get("WINOPS_DISCORD_CHANNEL_ID", "")
    if not token or not chan:
        fail(ValueError("Thiếu WINOPS_DISCORD_TOKEN / WINOPS_DISCORD_CHANNEL_ID trong .env"))
    flags: list[str] = []
    if rdp:
        flags.append("-rdp")
    if unattended_uac:
        flags.append("-UnattendedUac")
    payload = {
        "token": token,
        "channel": chan,
        "signing_pub_xml": signing_mod.public_key_xml(),
        "flags": flags,
    }
    typer.echo(json.dumps(payload, ensure_ascii=False))


signing_app = typer.Typer(help="Khoá ký lệnh điều khiển (chỉ máy này giữ private key).")
app.add_typer(signing_app, name="signing")


@signing_app.command("init")
def signing_init() -> None:
    """Tạo khoá ký RSA-2048 (nếu chưa có) và in public key XML để cài cho agent."""
    client.load_dotenv_if_present()
    from . import signing as signing_mod

    key = signing_mod.load_or_create_private_key()
    console.print(f"[green]Private key:[/] {signing_mod.key_path()} (chmod 600 — chỉ giữ trên máy này)")
    typer.echo(signing_mod.public_key_xml(key))


@signing_app.command("show")
def signing_show() -> None:
    """In public key XML (dùng khi cần cài agent thủ công)."""
    client.load_dotenv_if_present()
    from . import signing as signing_mod

    typer.echo(signing_mod.public_key_xml())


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


def _start_bot_background() -> dict[str, str]:
    """Chạy Discord Bot ở background thread, ghi log xoay vòng ra ~/.local/state/winops/bot.log để không vỡ TUI."""
    from logging.handlers import RotatingFileHandler

    state = {"status": "Đang kết nối Discord...", "error": ""}
    log_path = store.db_path().parent / "bot.log"
    log_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)

    def _worker() -> None:
        try:
            cfg = discord_bot.BotConfig.from_env()
            root_logger = logging.getLogger()
            for h in list(root_logger.handlers):
                root_logger.removeHandler(h)
            fh = RotatingFileHandler(log_path, maxBytes=2_000_000, backupCount=2, encoding="utf-8")
            fh.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(name)s: %(message)s"))
            root_logger.addHandler(fh)
            root_logger.setLevel(logging.INFO)

            bot_client = discord_bot.create_bot(cfg)
            orig_ready = getattr(bot_client, "on_ready", None)

            @bot_client.event
            async def on_ready():
                state["status"] = f"ONLINE ({bot_client.user})"
                if orig_ready:
                    await orig_ready()

            bot_client.run(cfg.token, log_handler=None)
        except Exception as exc:
            state["status"] = "LỖI"
            state["error"] = str(exc)

    thread = threading.Thread(target=_worker, name="winops-discord-bg", daemon=True)
    thread.start()
    return state


def _run_interactive_dashboard(bot_state: dict[str, str]) -> None:
    """Giao diện chính của `winops bot`: live danh sách máy màu sắc với ô tích bên trái + điều khiển song song."""
    selected_names: set[str] = set()
    cursor = 0

    while True:
        def _pick_screen(stdscr):
            nonlocal cursor
            curses.curs_set(0)
            stdscr.timeout(1000)
            colors = _init_colors()
            confirm_delete: str | None = None

            while True:
                rows = store.list_nodes()
                names_now = {n["name"] for n in rows}
                selected_names.intersection_update(names_now)
                if rows:
                    cursor = max(0, min(cursor, len(rows) - 1))
                else:
                    cursor = 0
                    confirm_delete = None

                stdscr.erase()
                h, w = stdscr.getmaxyx()
                online_count = sum(1 for n in rows if n["online"])
                bot_line = (
                    f" WinOps Bot: {bot_state['status']} | Máy: {online_count}/{len(rows)} online | Đã tích: {len(selected_names)}"
                )
                _safe_addstr(stdscr, 0, 0, bot_line, colors["header"])

                if bot_state["error"]:
                    _safe_addstr(stdscr, 1, 0, f" Lỗi Bot: {bot_state['error']}", colors["offline"])
                elif confirm_delete:
                    _safe_addstr(
                        stdscr,
                        1,
                        0,
                        f" Xóa máy '{confirm_delete}' khỏi danh sách? Bấm [y] xác nhận hoặc phím khác để hủy.",
                        colors["warn"],
                    )
                else:
                    help_line = " [↑/↓] Di chuyển  [Tab/Space] Tích  [a hoặc /a] Tất cả  [Enter/?] Menu lệnh  [x] Xóa máy  [i] Lệnh cài  [q] Thoát"
                    _safe_addstr(stdscr, 1, 0, help_line)
                _safe_addstr(stdscr, 2, 0, "─" * max(1, min(w - 1, 115)))

                if not rows:
                    _safe_addstr(stdscr, 4, 2, "Chưa có máy Windows nào gọi về Discord.")
                    _safe_addstr(stdscr, 5, 2, "Bấm phím [i] để xem lệnh 1 dòng cài trên Windows — cài xong máy sẽ tự hiện ở đây!")
                else:
                    visible_slots = max(1, h - 5)
                    start = max(0, min(cursor - visible_slots // 2, max(0, len(rows) - visible_slots)))
                    for offset, n in enumerate(rows[start : start + visible_slots]):
                        idx = start + offset
                        y = offset + 3
                        mark = "[x]" if n["name"] in selected_names else "[ ]"
                        st = "ONLINE " if n["online"] else "OFFLINE"
                        rdp_flag = "RDP:ON " if n["rdp_enabled"] else "RDP:OFF"
                        line = (
                            f" {mark} {n['name']:<20} {st}  CPU:{n['cpu_pct']:>5.1f}%  "
                            f"RAM:{n['ram_pct']:>5.1f}%  Disk:{n['disk_used_pct']:>5.1f}%  {rdp_flag}  IP:{n['local_ip'] or 'N/A'}"
                        )
                        base_attr = colors["online"] if n["online"] else colors["offline"]
                        if n["online"] and (n["cpu_pct"] >= 85 or n["ram_pct"] >= 85 or n["disk_used_pct"] >= 90):
                            base_attr = colors["warn"]
                        attr = (base_attr | curses.A_REVERSE) if idx == cursor else base_attr
                        _safe_addstr(stdscr, y, 0, line, attr)

                _safe_addstr(stdscr, h - 1, 0, f" Log bot: {store.db_path().parent / 'bot.log'}")
                stdscr.refresh()

                ch = stdscr.getch()
                if ch == -1:
                    continue
                if confirm_delete:
                    if ch in (ord("y"), ord("Y")):
                        store.remove_node(confirm_delete)
                        selected_names.discard(confirm_delete)
                    confirm_delete = None
                    continue
                if ch == ord("/"):
                    continue
                if ch in (ord("q"), 27):
                    return ("quit", [])
                if ch == ord("i"):
                    return ("install", [])
                if not rows:
                    continue
                if ch in (curses.KEY_UP, ord("k")):
                    cursor = (cursor - 1) % len(rows)
                elif ch in (curses.KEY_DOWN, ord("j")):
                    cursor = (cursor + 1) % len(rows)
                elif ch in (ord(" "), 9):  # Space hoặc Tab
                    name = rows[cursor]["name"]
                    if name in selected_names:
                        selected_names.remove(name)
                    else:
                        selected_names.add(name)
                elif ch == ord("a"):
                    if len(selected_names) == len(rows):
                        selected_names.clear()
                    else:
                        selected_names.update(names_now)
                elif ch == ord("x"):
                    confirm_delete = rows[cursor]["name"]
                elif ch in (10, 13, curses.KEY_ENTER, ord("?")):
                    chosen = [n["name"] for n in rows if n["name"] in selected_names]
                    if not chosen:
                        chosen = [rows[cursor]["name"]]
                    return ("run", chosen)

        mode, chosen = curses.wrapper(_pick_screen)
        if mode == "quit":
            console.print("Đã thoát WinOps Bot.")
            return
        if mode == "install":
            console.clear()
            try:
                cmd = deploy.windows_install_command(
                    bot_token=os.environ.get("WINOPS_DISCORD_TOKEN") or "",
                    channel_id=os.environ.get("WINOPS_DISCORD_CHANNEL_ID") or "",
                    enable_rdp=True,
                )
                console.print("[bold cyan]Lệnh 1 dòng cài trên máy Windows (PowerShell Run as Administrator):[/]\n")
                typer.echo(cmd)
            except Exception as exc:
                console.print(f"[red]Lỗi:[/] {escape(str(exc))}")
            typer.prompt("\nBấm Enter để quay lại danh sách máy", default="", show_default=False)
            continue

        console.clear()
        if _execute_menu_action(chosen):
            typer.prompt("\nBấm Enter để quay lại danh sách máy", default="", show_default=False)


@app.command()
def bot(
    headless: bool = typer.Option(False, "--headless", help="Chỉ chạy bot ngầm không mở giao diện (dùng cho systemd)"),
) -> None:
    """Chạy Discord Bot kèm giao diện tích chọn & điều khiển song song nhiều máy Windows."""
    client.load_dotenv_if_present()
    if headless or not (sys.stdin.isatty() and sys.stdout.isatty()):
        discord_bot.main()
        return
    bot_state = _start_bot_background()
    _run_interactive_dashboard(bot_state)


@app.command()
def mcp() -> None:
    """Chạy MCP Server (`winops-mcp`) trên stdio cho AI."""
    client.load_dotenv_if_present()
    mcp_server.main()


if __name__ == "__main__":
    app()
