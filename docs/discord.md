# Hướng dẫn WinOps (Thuần Discord + MCP)

## 1. Kiến trúc hoạt động

- **Windows Agent** (`scripts/install-win-agent.ps1`): cài bằng 1 dòng PowerShell, tạo Windows Scheduled Task `WinOps-Discord-Agent` chạy nền (`-WindowStyle Hidden`, không cửa sổ đen). Khi bật máy, Agent tự gửi `[WINOPS:HELLO]` kèm tên máy (`COMPUTERNAME`) và thông số lên kênh Discord, sau đó gửi `[WINOPS:HEARTBEAT]` mỗi 60 giây và kiểm tra lệnh `[WINOPS:CMD]` mỗi 5 giây.
- **Linux Discord Bot** (`winops-discord`): tự động lắng nghe `[WINOPS:HELLO]` / `[WINOPS:HEARTBEAT]` để đăng ký máy vào SQLite (`~/.local/state/winops/winops.db`), nhận slash command trên Discord, và hiện nút **Xác nhận chạy / Hủy bỏ** cho các lệnh thay đổi hệ thống (kể cả lệnh do AI đề xuất qua MCP).
- **Linux MCP Server** (`winops-mcp`): cho phép AI trên Linux (Claude Code, Antigravity, v.v.) xem danh sách mọi máy Windows đã tự đăng ký và điều khiển trực tiếp qua Discord.

## 2. Danh sách Slash Commands trên Discord

| Lệnh | Chức năng |
| --- | --- |
| `/nodes` | Liệt kê tất cả máy Windows đã tự báo danh (online/offline, CPU, RAM, Disk, IP, RDP) |
| `/ping <target>` | Ping kiểm tra máy Windows có đang phản hồi hay không |
| `/health <target>` | Đo tức thì CPU, RAM, ổ đĩa `C:`, uptime, RDP |
| `/sysinfo <target>` | Xem OS, CPU, RAM, IP và tài khoản đang đăng nhập |
| `/processes <target> [top]` | Xem top tiến trình tốn RAM/CPU nhất |
| `/service <target> <name> [status\|restart]` | Xem hoặc khởi động lại dịch vụ Windows (trong allowlist, có nút xác nhận) |
| `/rdp <target>` | Kiểm tra trạng thái Remote Desktop (Computer Use) & IP |
| `/history [limit] [task_id]` | Xem lịch sử audit SQLite hoặc chi tiết 1 task |
| `/install_cmd` | Sinh 1 dòng lệnh PowerShell cài cho máy Windows mới (trả về riêng tư) |

## 3. Chạy Bot liên tục trên Linux bằng `systemd --user`

Tạo tệp `~/.config/systemd/user/winops-discord.service`:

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

Bật dịch vụ:

```bash
systemctl --user daemon-reload
systemctl --user enable --now winops-discord
journalctl --user -u winops-discord -f
```

## 4. Gỡ cài đặt trên Windows

Chạy trong PowerShell (Administrator):

```powershell
.\scripts\install-win-agent.ps1 -Uninstall
```
