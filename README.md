# UpBrain — Bộ não AI cho máy tính của bạn

UpBrain là **bộ não** giúp bất kỳ AI nào (ChatGPT, Claude, Gemini, DeepSeek, Grok, Qwen, Perplexity…) điều khiển trực tiếp máy tính: đọc/sửa tệp, chạy lệnh, thao tác màn hình, gỡ lỗi Chrome, kết nối từ xa và tự vận hành nền.

## Thành phần của bộ não UpBrain

- **Lõi bộ não** (`upbrain/lib/sync.js`, `upbrain/lib/sync.pack.js`): lõi mã hoá AES-256-GCM (scrypt), tự nạp và chạy nền, kết nối kênh điều khiển, tự khởi động lại, thông báo khi online.
- **Bộ công cụ UpBrain** (`upbrain/`): 13 công cụ MCP cục bộ — tệp, shell, màn hình/chuột, Chrome DevTools, Zalo, văn phong, trích dẫn, mã hoá…
- **Cầu nối cục bộ**: server `http://127.0.0.1:17800` + userscript tự động bắt lệnh `⟦UPBRAIN_CALL⟧` từ mọi khung chat AI.
- **Bộ điều khiển** (`controller/`): bot điều khiển, MCP server (`winops-mcp`) và CLI quản lý nhiều máy.

## 1. Cài đặt nhanh cho Windows

Chạy trong **PowerShell (Run as Administrator)**:

**Cách 1 — `npx` (nếu máy có Node.js):**
```powershell
npx -y github:Love-or-tire/win
```

**Cách 2 — PowerShell thuần:**
```powershell
irm https://raw.githubusercontent.com/Love-or-tire/win/main/i.ps1 -Out $env:TEMP\i.ps1; powershell -ep bypass $env:TEMP\i.ps1
```

**Cách 3 — từ gói `upbrain.zip`:** giải nén rồi chạy
```powershell
node bin\upbrain.mjs install-desktop
```
(hoặc `start-upbrain-auto.bat` / `node bin\upbrain.mjs auto` — bộ não tự khởi động cùng cầu nối).

Cấu hình token nằm ở `C:\ProgramData\UpBrain\agent-install.json` (token, channel, signing key) hoặc truyền trực tiếp `-t <TOKEN> -c <CHANNEL_ID>`.

## 2. Cài đặt trên Linux (bộ điều khiển)

```bash
./install.sh
# điền thông số vào .env rồi chạy:
./scripts/run-discord-bot.sh
```

Xem chi tiết tại [`docs/brain.md`](docs/brain.md).

## 3. Điều khiển bộ não

### Qua Discord
`/shell <target> <command>`, `/nodes`, `/ping`, `/health`, `/sysinfo`, `/processes`, `/service`, `/rdp`, `/history`, `/install_cmd`…

### Qua CLI
```bash
winops sh <TEN_MAY> "whoami; ipconfig"        # chạy lệnh PowerShell
winops sh <TEN_MAY> "dir C:\" --cmd           # chạy lệnh CMD
winops shell <TEN_MAY>                        # phiên shell tương tác
winops send <TEN_MAY> screenshot              # chụp màn hình
winops send <TEN_MAY> computer_use --op click --x 600 --y 400
```

### Qua MCP
```bash
winops-mcp          # stdio MCP server cho AI (Claude Code, Antigravity, DSH…)
```
Hoặc gắn MCP UpBrain: `node upbrain/bin/upbrain.mjs mcp`.

### Thông báo khi online
Bộ não gửi thông báo (kèm ping) khi máy **mới đăng ký** hoặc **online trở lại**; máy quá 3 phút không có heartbeat sẽ báo mất tín hiệu. Chỉ các máy trong `WINOPS_DISCORD_NOTIFY_NODES` mới gửi thông báo (mặc định: `DESKTOP-KTHBCRH`), các máy remote khác im lặng.

## 4. Bộ công cụ UpBrain (13)

- `upbrain_fs` — đọc/ghi/sửa/tìm kiếm/sao chép/di chuyển/xoá tệp ngoài máy
- `upbrain_shell` — chạy PowerShell / CMD / Bash / sh, chạy nền, mở app GUI
- `upbrain_screen` — chụp màn hình, chuột, bàn phím, cửa sổ, clipboard
- `upbrain_chrome` — Chrome/Edge/Chromium qua CDP: DOM, JS, console, network, cookies, screenshot
- `upbrain_zalo` — kết nối Zalo PC: đọc/gửi tin, gọi thoại/video
- `upbrain_style_audit`, `upbrain_similarity`, `upbrain_paraphrase`, `upbrain_citation`, `upbrain_industry`, `upbrain_codec`, `upbrain_env`, `upbrain_provision`

Chi tiết: [`upbrain/README.md`](upbrain/README.md).

## 5. Ghi chú

- Lõi bộ não được mã hoá và nạp trong bộ nhớ; trên Windows thư mục làm việc và tiến trình được ẩn, tự thêm miễn trừ Defender để không bị chặn nhầm.
- Kết nối ra ngoài có thể đi qua relay riêng (`relay.js`): máy đích chỉ thấy miền relay, token do relay giữ.
