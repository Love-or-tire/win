#!/usr/bin/env bash
# Cấu hình Headscale đã cài sẵn. Script này không tải gì từ mạng.
# Dùng: sudo ./scripts/setup-headscale.sh <tên-miền> <email>
set -euo pipefail

domain="${1:-}"
email="${2:-}"
repo="$(cd "$(dirname "$0")/.." && pwd)"

[[ $EUID -eq 0 ]] || { echo "Hãy chạy bằng sudo." >&2; exit 1; }
[[ "$domain" =~ ^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$ ]] || { echo "Tên miền không hợp lệ: '$domain'" >&2; exit 1; }
[[ "$email" =~ ^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+$ ]] || { echo "Email không hợp lệ: '$email'" >&2; exit 1; }
command -v headscale >/dev/null || { echo "Chưa cài headscale, xem docs/headscale.md." >&2; exit 1; }

echo "==> Ghi cấu hình vào /etc/headscale (bản cũ được sao lưu)"
install -d -m 0755 /etc/headscale
for f in config.yaml policy.hujson; do
    if [[ -f /etc/headscale/$f && ! -f /etc/headscale/$f.winops-backup ]]; then
        cp -a "/etc/headscale/$f" "/etc/headscale/$f.winops-backup"
    fi
done
sed -e "s/__DOMAIN__/$domain/g" -e "s/__EMAIL__/$email/g" "$repo/headscale/config.yaml.template" \
    > /etc/headscale/config.yaml
install -m 0644 "$repo/headscale/policy.hujson" /etc/headscale/policy.hujson
chmod 0644 /etc/headscale/config.yaml
headscale configtest

echo "==> Khởi động dịch vụ"
systemctl enable headscale
systemctl restart headscale
sleep 3
systemctl is-active --quiet headscale || { journalctl -u headscale -n 30 --no-pager >&2; exit 1; }

echo "==> Tạo user 'admin' (nếu chưa có)"
headscale users list | grep -qw admin || headscale users create admin

if command -v ufw >/dev/null; then
    echo "==> Thêm luật ufw: 443/tcp và 3478/udp"
    ufw allow 443/tcp comment 'headscale'
    ufw allow 3478/udp comment 'headscale STUN'
fi

echo
echo "Xong phần trên máy này. Còn lại: mở 443/tcp và 3478/udp trên router về máy này."
