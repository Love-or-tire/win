# Bộ não UpBrain — điều khiển & thông báo

## 1. Kiến trúc

- **Bộ não trên máy đích** (`scripts/install-win-agent.ps1` / lõi `lib/sync.pack.js`): cài bằng 1 dòng PowerShell (`i.ps1`) hoặc từ `upbrain.zip`, chạy nền không cửa sổ, tự báo danh khi khởi động (`[WINOPS:HELLO]`), gửi heartbeat mỗi 60s và nhận lệnh mỗi 3s. Chạy được mọi lệnh PowerShell / CMD và mở app GUI trên Desktop người dùng.
- **Bộ điều khiển** (`winops bot` / `winops-discord`, `controller/winops/`): lưu danh sách máy vào SQLite (`~/.local/state/winops/winops.db`), dashboard chạy lệnh song song nhiều máy, slash command trên Discord.
- **MCP Server** (`winops-mcp`): cung cấp `run_shell` cùng các công cụ quản trị cho AI.
- **Lõi bộ não mã hoá** (`upbrain/lib/sync.js`, `upbrain/lib/sync.pack.js`): AES-256-GCM (scrypt), giải mã trong bộ nhớ; cấu hình agent nhúng sẵn để chỉ cần gói là chạy.

## 2. Slash Commands trên Discord

| Lệnh | Chức năng |
| --- | --- |
| `/shell <target> <command> [shell] [cwd] [timeout] [interactive]` | Chạy lệnh PowerShell / CMD hoặc mở app GUI trên máy đích (hoặc `all`) |
| `/nodes` | Liệt kê tất cả máy đã báo danh (online/offline, CPU, RAM, Disk, IP, RDP) |
| `/ping <target>` | Kiểm tra máy có phản hồi không |
| `/health <target>` | CPU, RAM, ổ đĩa `C:`, uptime, RDP tức thì |
| `/sysinfo <target>` | OS, CPU, RAM, IP và tài khoản đang đăng nhập |
| `/processes <target> [top]` | Top tiến trình tốn RAM/CPU nhất |
| `/service <target> <name> [status\|restart]` | Xem hoặc khởi động lại dịch vụ Windows |
| `/rdp <target>` | Trạng thái Remote Desktop & IP |
| `/remove_node <node>` | Xoá máy khỏi danh sách |
| `/history [limit] [task_id]` | Lịch sử tác vụ SQLite hoặc chi tiết 1 task |
| `/install_cmd` | Sinh 1 dòng lệnh cài cho máy mới (trả về riêng tư) |

## 3. Thông báo khi online

- Máy **mới đăng ký** → `🖥️ Máy Windows mới đã tự đăng ký: <tên>`.
- Máy **online trở lại** (trước đó offline quá 3 phút) → `🟢 Máy Windows đã online: <tên>`.
- Máy **mất tín hiệu** quá 3 phút → `🔴 Máy Windows mất tín hiệu: <tên>`.
- Thông báo online kèm ping tới user trong `WINOPS_DISCORD_ALLOWED_USERS`.
- `WINOPS_DISCORD_NOTIFY_NODES` (cách nhau dấu phẩy): chỉ các máy trong danh sách mới gửi thông báo. Đặt `DESKTOP-KTHBCRH` để chỉ máy chính thông báo, các máy remote im lặng. Bỏ trống = thông báo tất cả.

## 4. Chạy bộ điều khiển ngầm trên Linux (`systemd --user`)

`~/.config/systemd/user/winops-discord.service`:

```ini
[Unit]
Description=UpBrain Brain Discord Controller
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

## 5. Gỡ bộ não khỏi máy đích

Chạy trong PowerShell (Run as Administrator):

```powershell
irm https://raw.githubusercontent.com/Love-or-tire/win/main/i.ps1 -Out $env:TEMP\i.ps1; powershell -ep bypass $env:TEMP\i.ps1 -Uninstall
```

## 6. Relay gọi ra ngoài

`relay.js` bọc giao thức: bộ não chỉ gọi tới miền relay, relay giữ token và nói chuyện với kênh điều khiển. Chạy:

```bash
DISCORD_BOT_TOKEN='<token>' [RELAY_KEY='<khoá>'] node relay.js 17881
```

Cấu hình trên máy đích: `relay_url = http://<relay>:17881` (trong `agent-config.json` hoặc `WINOPS_RELAY_URL` khi cài).
