# Tùy chọn: tự làm máy chủ bằng Headscale

Chỉ dùng khi có IP công khai tĩnh. Mặc định dự án dùng Tailscale, xem [README](../README.md).

## 1. Máy chủ Headscale (trên máy Linux này)

Máy Windows và Linux dùng ứng dụng Tailscale, nhưng đăng nhập vào **máy chủ của bạn** thay vì dịch vụ Tailscale.

**Điều kiện bắt buộc**

- Router có IP công khai và bạn chuyển tiếp được **443/tcp** và **3478/udp** về máy này. Nếu IP WAN trên router
  khác IP công khai của bạn (CGNAT), hoặc bạn đang dùng Wi-Fi phát từ điện thoại, cách này không chạy:
  dùng VPS, hoặc quay lại Tailscale (bỏ `-LoginServer`, dùng `../tailscale/acl.example.json`).
- Một tên miền trỏ về IP công khai đó (DNS động nếu IP thay đổi). Không dùng đuôi `winops.internal`.
- Máy này bật 24/7.

**Cài** gói `.deb` Headscale 0.29.x từ
[trang phát hành chính thức](https://github.com/juanfont/headscale/releases) (đối chiếu checksum ở trang đó),
rồi cấu hình:

```bash
sudo apt install ./headscale_0.29.9_linux_amd64.deb
```

```bash
sudo ./scripts/setup-headscale.sh vpn.ten-mien-cua-ban.com email@cua-ban.com
```

## 2. Máy điều khiển (cũng là máy Linux này)

Cài Tailscale từ kho chính thức (https://tailscale.com/download/linux). Nếu router không cho máy trong nhà
gọi ngược tên miền công khai, thêm `127.0.0.1 vpn.ten-mien-cua-ban.com` vào `/etc/hosts`.

```bash
sudo tailscale up --login-server https://vpn.ten-mien-cua-ban.com --advertise-tags=tag:linux-controller
```

Lệnh in ra một URL chứa Auth ID. Ở terminal khác:

```bash
sudo headscale auth register --user admin --auth-id <AUTH_ID>
```

Trên Windows, thêm `-LoginServer https://vpn.ten-mien-cua-ban.com` khi chạy script, rồi duyệt bằng
`sudo headscale auth register`.
