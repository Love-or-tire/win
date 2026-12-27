# Hướng dẫn WinOps (Discord + Remote Shell + MCP)

## 1. Kiến trúc hoạt động

- **Windows Agent** (`scripts/install-win-agent.ps1`): cài bằng 1 dòng PowerShell (`i.ps1`), tạo Scheduled Task `WinOps-Discord-Agent` chạy ngầm không cửa sổ đen, tự báo danh `[WINOPS:HELLO]` khi bật máy, gửi `[WINOPS:HEARTBEAT]` mỗi 60s và nhận lệnh mỗi 3s. Hỗ trợ chạy mọi lệnh PowerShell / CMD và tự đẩy app GUI (`google-chrome`, `notepad`, `--gui`...) thẳng lên màn hình Desktop của user đang đăng nhập.
- **Linux Discord Bot & TUI** (`winops bot` / `winops-discord`): tự động lưu danh sách máy vào SQLite (`~/.local/state/winops/winops.db`), cung cấp dashboard chọn nhiều máy chạy lệnh song song và các slash command trên Discord.
- **Linux MCP Server** (`winops-mcp`): cung cấp `run_shell` cùng các công cụ quản trị cho AI (Claude Code, Antigravity...).

## 2. Slash Commands trên Discord

| Lệnh | Chức năng |
| --- | --- |
| `/shell <target> <command> [shell] [cwd] [timeout] [interactive]` | Chạy bất kỳ lệnh PowerShell / CMD hoặc mở app GUI trên máy Windows (hoặc `all`) |
| `/nodes` | Liệt kê tất cả máy Windows đã tự báo danh (online/offline, CPU, RAM, Disk, IP, RDP) |
| `/ping <target>` | Ping kiểm tra máy Windows có đang phản hồi hay không |
| `/health <target>` | Đo tức thì CPU, RAM, ổ đĩa `C:`, uptime, RDP |
| `/sysinfo <target>` | Xem OS, CPU, RAM, IP và tài khoản đang đăng nhập |
| `/processes <target> [top]` | Xem top tiến trình tốn RAM/CPU nhất |
| `/service <target> <name> [status\|restart]` | Xem hoặc khởi động lại dịch vụ Windows |
| `/rdp <target>` | Kiểm tra trạng thái Remote Desktop (Computer Use) & IP |
| `/remove_node <node>` | Xóa máy Windows cũ khỏi danh sách |
| `/history [limit] [task_id]` | Xem lịch sử tác vụ SQLite hoặc chi tiết 1 task |
| `/install_cmd` | Sinh 1 dòng lệnh PowerShell cài cho máy Windows mới (trả về riêng tư) |

## 3. Chạy Bot ngầm liên tục trên Linux (`systemd --user`)

Tạo `~/.config/systemd/user/winops-discord.service`:

```ini
[Unit]
Description=WinOps Discord Bot
After=network-online.target

[Service]
Type=simple
WorkingDirectory=%h/winops
ExecStart=%h/winops/scripts/run-discord-bot.sh
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
```

```bash
systemctl --user daemon-reload
systemctl --user enable --now winops-discord
```

## 4. Gỡ cài đặt trên Windows

Chạy trong PowerShell (Run as Administrator):

```powershell
irm https://raw.githubusercontent.com/Love-or-tire/win/main/i.ps1 -Out $env:TEMP\i.ps1; powershell -ep bypass $env:TEMP\i.ps1 -Uninstall
```
