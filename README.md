# winops

Quản trị máy Windows từ terminal Linux qua Internet: **Tailscale + OpenSSH Server của Windows + Ansible + CLI/MCP**.
Không có agent tự chế, không mở cổng 22/3389 ra Internet (không phải mở cổng nào trên router).

```
Linux (tag:linux-controller) ──Tailscale/WireGuard──> Windows (tag:win-node) : 22
  winops CLI ─┐                                          sshd + PowerShell
  winops-mcp ─┴─> ansible-playbook (3 playbook cố định)
                  └─> audit.db (SQLite)
```

## Cài nhanh

**Bước 0 (một lần, trên web):** tạo tài khoản Tailscale, dán [tailscale/acl.example.json](tailscale/acl.example.json)
vào **Access controls**. File này thay chính sách "cho phép tất cả"; Tailnet đang dùng việc khác thì gộp thủ công.

**Máy Linux**:

```bash
git clone https://github.com/Love-or-tire/win ~/winops && ~/winops/install.sh
```

**Máy Windows:** trên Linux, sinh lệnh cài:

```bash
winops win-command --disable-sleep
```

Dán dòng in ra vào PowerShell **Run as Administrator**. Lệnh tải script đúng commit của bạn, kiểm SHA256 rồi mới
chạy; sai một byte là dừng. Thêm `--remote-desktop` nếu muốn computer use (Windows Pro). Kho phải để public thì
máy Windows mới tải được.

**Thêm máy vào danh sách** (tên lấy từ dòng `MagicDNS` script in ra):

```bash
winops add office-pc01 -u winadmin -g office
```

Trước khi dùng, nạp key vào agent (Ansible không được hỏi passphrase):

```bash
ssh-add ~/.ssh/winops
```

Allowlist service/ứng dụng sửa ở [ansible/group_vars/all.yml](ansible/group_vars/all.yml).

Script Windows cài/kiểm chữ ký Tailscale và bật unattended; cài `OpenSSH.Server`; tắt mọi luật firewall khác mở
cổng 22; đặt PowerShell làm shell SSH; nạp key với ACL đúng; tắt đăng nhập mật khẩu; bật Script Block Logging.
Muốn chạy không qua GitHub: chép script sang máy, rồi `.\setup-win-openssh.ps1 -PubKeyFile .\winops.pub`.
Tự làm máy chủ thay cho Tailscale: [docs/headscale.md](docs/headscale.md).

## Xác nhận SSH host key lần đầu

Script in fingerprint ED25519 ở cuối. Trên Linux:

```bash
ssh -i ~/.ssh/winops -o HostKeyAlgorithms=ssh-ed25519 winadmin@office-pc01.your-tailnet.ts.net
```

So fingerprint trên màn hình với fingerprint Windows đã in. **Chỉ gõ `yes` khi trùng khớp.** Ansible chạy với
`StrictHostKeyChecking=yes` nên máy chưa xác nhận sẽ bị từ chối.

## CLI

```bash
winops nodes
winops run health_check --group windows --forks 10
winops run service_manage -g office -e service_name=Spooler                      # chỉ xem
winops run service_manage -g office -e service_name=Spooler -e service_action=restart   # xem trước, hỏi y/N
winops run app_deploy -g lab -e app_name=example-app -e app_version=1.2.0 --dry-run
winops apply <task_id>
winops history
winops history --task <task_id>
```

`--timeout` là timeout kết nối SSH; `--max-runtime` giới hạn cả lần chạy. Audit nằm ở
`~/.local/state/winops/audit.db` (đổi bằng `WINOPS_DB`).

Để dùng `app_deploy`: đặt file MSI vào `app_source_dir`, ghi `sha256sum` của nó vào `app_catalog`.

## MCP server cho AI

Claude Code (chạy trong thư mục `winops`):

```bash
claude mcp add winops --env WINOPS_CALLER=claude -- "$PWD/.venv/bin/winops-mcp"
```

Client khác (`mcpServers`):

```json
{
  "mcpServers": {
    "winops": {
      "command": "/duong/dan/winops/.venv/bin/winops-mcp",
      "env": { "WINOPS_CALLER": "claude", "SSH_AUTH_SOCK": "/duong/dan/ssh-agent.sock" }
    }
  }
}
```

Tool: `list_nodes`, `check_health`, `plan_task`, `get_task_result`. **Không có tool áp dụng**: AI đưa `task_id`,
bạn tự chạy `winops apply <task_id>` và gõ `y`. Kế hoạch dùng một lần, hết hạn sau 30 phút, và bị từ chối nếu
inventory/playbook/allowlist đã đổi.

## Computer use: AI thao tác màn hình qua Remote Desktop (tùy chọn, Windows Pro)

Sinh lệnh bằng `winops win-command --remote-desktop`. Nên dùng một tài khoản **thường** riêng cho AI: tạo nó
trước, rồi thêm `-RdpUser "$env:COMPUTERNAME\aiuser"` vào cuối lệnh.

```powershell
net user aiuser * /add
```

Trên Linux, cài Remmina rồi mở kết nối (tự gõ mật khẩu, so chứng chỉ ở lần đầu):

```bash
sudo apt install remmina remmina-plugin-rdp
```

```bash
remmina -c rdp://aiuser@office-pc01.your-tailnet.ts.net
```

AI cần một công cụ điều khiển màn hình Linux (ví dụ MCP `linux-desktop`) và chỉ thao tác trong cửa sổ Remmina.

- Đường này **không** qua allowlist, `y/N` hay audit log của `winops`: AI làm được mọi thứ tài khoản đó làm được. Hãy ngồi xem khi AI làm.
- AI điều khiển màn hình Linux thì cũng thấy các cửa sổ khác trên máy Linux. Đóng những thứ nhạy cảm trước.
- Khi có người kết nối RDP, màn hình tại máy Windows chuyển sang khóa.
- Tắt lại: Settings → System → Remote Desktop → Off.
- Windows Home không hỗ trợ; script sẽ dừng trước khi thay đổi gì.

## Giới hạn cần biết

- Câu hỏi `y/N` chặn được AI chỉ dùng MCP. AI có **quyền chạy shell** trên cùng tài khoản Linux có thể giả lập
  terminal, gọi thẳng `ssh`/`ansible` hoặc sửa audit log. Muốn tách thật: chạy `winops-mcp` và agent dưới user
  Linux khác với người quản trị, không cho agent truy cập SSH key của người.
- `--check` chỉ là mô phỏng. Với `app_deploy`, bước cài không được chạy thử.
- Tài khoản SSH thuộc Administrators có toàn quyền trên máy Windows đó. Hãy bảo vệ máy Linux và private key.

## Tích hợp Discord Bot & Windows Background Heartbeat Agent

Xem hướng dẫn đầy đủ tại [docs/discord.md](docs/discord.md):

- **Windows Background Agent (1 lệnh cài, chạy ẩn không cửa sổ đen):** cài bằng Windows Scheduled Task (`WinOps-Discord-Heartbeat`), định kỳ gửi trạng thái CPU/RAM/Disk/Uptime/Tailscale/SSH/RDP vào Discord Webhook.
  ```bash
  # Cài trọn bộ (Tailscale + OpenSSH + RDP + Discord Heartbeat Agent):
  winops win-command --disable-sleep --remote-desktop --discord-webhook "https://discord.com/api/webhooks/..."

  # Hoặc chỉ cài riêng Discord Heartbeat Agent:
  winops discord-command --webhook "https://discord.com/api/webhooks/..." --interval 5
  ```
- **Discord Bot (`winops-discord`):** chạy trên máy Linux controller, hỗ trợ đầy đủ slash command quản trị `winops` (`/nodes`, `/health`, `/service`, `/deploy`, `/apply`, `/history`, `/add_node`, `/win_command`, `/agent_command`) và Computer Use (`/rdp`), có nút xác nhận cho mọi tác vụ thay đổi hệ thống và cảnh báo tự động khi node đổi trạng thái online/offline.

## Test

```bash
pytest
```
