# winops

Quản trị và giám sát máy Windows từ **Linux**, **Discord** và **AI (MCP)** — **chỉ dùng duy nhất Discord**, không cần Tailscale, OpenSSH hay Ansible.

```
Windows (1 lệnh PowerShell, chạy ẩn không cửa sổ đen)
   │  Tự động báo danh tên máy ([WINOPS:HELLO]) + Heartbeat + Nhận lệnh allowlist
   ▼
Discord (1 kênh quản trị riêng tư)
   ▲
   │  Slash commands + Nút xác nhận + Lưu SQLite (~/.local/state/winops/winops.db)
Linux Controller
   ├── winops-discord (Discord Bot)
   ├── winops-mcp     (MCP Server cho AI điều khiển các máy Windows)
   └── winops         (CLI cục bộ)
```

## Tính năng chính

- **Tự động nhận diện máy**: Hễ máy Windows nào chạy lệnh cài, nó tự báo danh tên máy lên Discord và lập tức xuất hiện trong `/nodes` (Discord), `winops nodes` (Linux CLI) và `list_nodes` (MCP cho AI).
- **1 dòng lệnh cài trên Windows**: Tải đúng commit, kiểm tra SHA256, tạo Scheduled Task chạy ẩn dưới nền (`SYSTEM`, không mở cửa sổ đen), tự chạy lại khi khởi động máy và có `-Uninstall` để gỡ sạch.
- **Điều khiển từ Discord & AI (MCP) an toàn**:
  - Allowlist tác vụ cố định (`ping`, `health_check`, `system_info`, `process_list`, `service_status`, `service_restart`, `rdp_info`) — **không có thực thi shell tùy ý**.
  - Mọi tác vụ thay đổi hệ thống (`service_restart`) đều hiển thị nút **Xác nhận chạy / Hủy bỏ** trên Discord (chỉ Admin trong `WINOPS_DISCORD_ALLOWED_USERS` mới bấm được).
  - Ghi Audit Log đầy đủ vào SQLite (`~/.local/state/winops/winops.db`).

## Cài nhanh

### 1. Trên máy Linux

```bash
git clone https://github.com/Love-or-tire/win ~/winops
~/winops/install.sh
```

Tạo tệp `~/winops/.env` (quyền `600`, không push lên git):

```env
WINOPS_DISCORD_TOKEN=<bot-token>
WINOPS_DISCORD_GUILD_ID=<server-id>
WINOPS_DISCORD_CHANNEL_ID=<channel-id>
WINOPS_DISCORD_ALLOWED_USERS=<discord-user-id-cua-ban>
```

Chạy Discord Bot:

```bash
~/winops/scripts/run-discord-bot.sh
```

### 2. Trên máy Windows (1 dòng lệnh)

Lấy lệnh 1 dòng bằng `/install_cmd` ngay trên Discord, hoặc trên Linux chạy:

```bash
set -a && . ~/winops/.env && set +a
winops install-cmd
```

Dán dòng lệnh in ra vào **PowerShell (Run as Administrator)** trên máy Windows. Sau ~3 giây, tên máy Windows đó sẽ tự xuất hiện trên Discord!

### 3. Lắp MCP để AI trên Linux điều khiển các máy Windows

**Claude Code:**
```bash
claude mcp add winops -- "$HOME/winops/scripts/run-mcp.sh"
```

**Client MCP khác (`mcpServers`):**
```json
{
  "mcpServers": {
    "winops": {
      "command": "/duong/dan/winops/scripts/run-mcp.sh"
    }
  }
}
```

Các tool MCP cho AI: `list_nodes`, `ping_node`, `check_health`, `get_system_info`, `get_processes`, `check_service`, `get_rdp_info`, `plan_service_restart` (gửi nút duyệt lên Discord), `get_task_result`.

Xem hướng dẫn chi tiết (tạo Bot, systemd chạy nền, gỡ cài đặt Windows) tại [docs/discord.md](docs/discord.md).

## Test

```bash
pytest
```
