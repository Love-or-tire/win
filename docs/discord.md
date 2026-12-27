# Tích hợp Discord Bot & Windows Background Heartbeat Agent

Tích hợp này bổ sung hai thành phần đồng bộ với kiến trúc bảo mật của `winops`:

1. **Windows Background Heartbeat Agent** (`scripts/install-discord-agent.ps1`): cài bằng **1 dòng lệnh PowerShell** (kiểm SHA256 đúng commit), tạo Windows Scheduled Task chạy ẩn dưới nền (không hiện cửa sổ đen) để định kỳ gửi trạng thái máy Windows (CPU, RAM, ổ đĩa, uptime, IP/MagicDNS Tailscale, trạng thái `sshd`/`Tailscale`/`RDP`) lên Discord Webhook.
2. **Discord Bot** (`winops-discord`): chạy trên máy Linux controller, cung cấp đầy đủ slash command quản trị terminal (`winops` qua Ansible + allowlist + audit.db + nút xác nhận) và hỗ trợ Computer Use (`/rdp`), kèm vòng lặp tự động cảnh báo khi máy chuyển trạng thái `online` ↔ `offline`.

---

## Phần 1: Chuẩn bị trên Discord

### 1.1 Tạo Discord Webhook (cho máy Windows gọi liên tục vào kênh)
1. Vào kênh Discord bạn muốn nhận báo cáo → **Edit Channel** → **Integrations** → **Webhooks** → **New Webhook**.
2. Sao chép **Webhook URL** (dạng `https://discord.com/api/webhooks/<id>/<token>`).

### 1.2 Tạo Discord Bot (để điều khiển `winops` từ Discord)
1. Truy cập [Discord Developer Portal](https://discord.com/developers/applications) → **New Application** → đặt tên (vd. `WinOps Bot`).
2. Vào mục **Bot** → bấm **Reset Token** và sao chép `WINOPS_DISCORD_TOKEN`.
3. Vào mục **OAuth2 → URL Generator**:
   - Scopes: chọn `bot` và `applications.commands`.
   - Bot Permissions: chọn `Send Messages`, `Embed Links`, `Read Message History`.
   - Mở URL sinh ra để mời bot vào server Discord của bạn.
4. Lấy **User ID** của bạn (bật *Developer Mode* trong Discord Settings → chuột phải tên bạn → **Copy User ID**) để điền vào `WINOPS_DISCORD_ALLOWED_USERS`.

---

## Phần 2: Cài và chạy Discord Bot trên Linux controller

Cài thêm thư viện `discord.py` vào `.venv` của `winops`:

```bash
cd ~/winops
.venv/bin/pip install -e ".[ansible,discord]"
ln -sfn "$PWD/.venv/bin/winops-discord" "$HOME/.local/bin/winops-discord"
```

Chạy thử bot:

```bash
export WINOPS_DISCORD_TOKEN="bot_token_cua_ban"
export WINOPS_DISCORD_ALLOWED_USERS="123456789012345678"
export WINOPS_DISCORD_CHANNEL_ID="987654321098765432"   # tùy chọn: kênh nhận cảnh báo online/offline
export WINOPS_DISCORD_GUILD_ID="111222333444555666"     # tùy chọn: sync slash command tức thì cho server này
export WINOPS_DISCORD_POLL_SECONDS="60"                 # chu kỳ kiểm tra trạng thái node (giây, >= 15)

winops-discord
```

> **Lưu ý bảo mật:** Bot bắt buộc phải có `WINOPS_DISCORD_ALLOWED_USERS` và chỉ những User ID nằm trong danh sách này mới dùng được lệnh hoặc bấm nút xác nhận. Có thể bật thêm `WINOPS_DISCORD_RESTRICT_CHANNEL=1` nếu muốn khóa bot chỉ nhận lệnh trong `WINOPS_DISCORD_CHANNEL_ID`.

### Chạy bot liên tục dưới nền bằng `systemd --user`

Tạo tệp `~/.config/systemd/user/winops-discord.service`:

```ini
[Unit]
Description=WinOps Discord Bot
After=network-online.target

[Service]
Type=simple
WorkingDirectory=%h/winops
Environment=WINOPS_DISCORD_TOKEN=THAY_TOKEN_VAO_DAY
Environment=WINOPS_DISCORD_ALLOWED_USERS=THAY_USER_ID_VAO_DAY
Environment=WINOPS_DISCORD_CHANNEL_ID=THAY_CHANNEL_ID_VAO_DAY
Environment=SSH_AUTH_SOCK=%t/ssh-agent.socket
ExecStart=%h/winops/.venv/bin/winops-discord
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

---

## Phần 3: Cài Windows Background Heartbeat Agent (1 dòng lệnh, không cửa sổ đen)

> Nhớ `git commit` và `git push` lên GitHub trước khi sinh lệnh, vì `winops` luôn ghim đúng commit và kiểm tra SHA256.

### Cách A: Cài trọn bộ (Tailscale + OpenSSH + Computer Use RDP + Discord Heartbeat)

Trên máy Linux (hoặc gõ `/win_command` ngay trên Discord):

```bash
winops win-command --disable-sleep --remote-desktop \
  --discord-webhook "https://discord.com/api/webhooks/ID/TOKEN" \
  --heartbeat-minutes 5
```

### Cách B: Chỉ cài riêng Windows Heartbeat Agent

Trên máy Linux (hoặc gõ `/agent_command` ngay trên Discord):

```bash
winops discord-command \
  --webhook "https://discord.com/api/webhooks/ID/TOKEN" \
  --interval 5
```

Dán dòng lệnh in ra vào **PowerShell (Run as Administrator)** trên máy Windows.

### Những gì script tạo trên Windows
- Thư mục `C:\ProgramData\WinOps\` (chỉ `Administrators` và `SYSTEM` có quyền truy cập):
  - `discord-agent.ps1`: script thu thập CPU, RAM, Disk `C:`, Uptime, Tailscale IP/MagicDNS, trạng thái `sshd`/`Tailscale`/`RDP` và gửi Embed lên Discord Webhook.
  - `discord-agent.json`: cấu hình Webhook URL & chu kỳ.
  - `discord-agent.log`: log chạy định kỳ (tự xoay vòng khi > 1 MB).
- Windows Scheduled Task tên **`WinOps-Discord-Heartbeat`** chạy dưới tài khoản `SYSTEM` với `-WindowStyle Hidden -NonInteractive -NoProfile` (hoàn toàn chạy nền, không mở cửa sổ console đen), kích hoạt khi khởi động máy và lặp lại mỗi `N` phút.

### Gỡ cài đặt trên Windows

```powershell
.\scripts\install-discord-agent.ps1 -Uninstall
```

---

## Danh sách Slash Commands của Discord Bot

| Lệnh | Chức năng |
| --- | --- |
| `/nodes` | Liệt kê tất cả máy Windows trong `inventory.yml` kèm IP và trạng thái Tailscale |
| `/health [target]` | Kiểm tra SSH, CPU, RAM, ổ đĩa, uptime (chỉ đọc) |
| `/service <target> <name> [status\|restart]` | Xem hoặc lập kế hoạch khởi động lại dịch vụ trong allowlist (có nút Xác nhận/Hủy) |
| `/deploy <target> <app> <version>` | Xem trước và triển khai MSI từ `app_catalog` (có nút Xác nhận/Hủy) |
| `/apply <task_id>` | Xem lại và duyệt kế hoạch đang chờ (bao gồm kế hoạch AI tạo qua `winops-mcp`) |
| `/history [limit] [task_id]` | Xem lịch sử audit SQLite hoặc chi tiết một task |
| `/add_node <name> <user> [group]` | Thêm máy mới từ Tailnet vào `inventory.yml` |
| `/win_command` | Sinh lệnh 1 dòng cài đầy đủ cho Windows (trả về riêng tư) |
| `/agent_command` | Sinh lệnh 1 dòng cài riêng Windows Heartbeat Agent chạy nền (trả về riêng tư) |
| `/rdp <node> [user]` | Lấy thông tin & lệnh Remmina để mở phiên Computer Use (Remote Desktop qua Tailscale) |
