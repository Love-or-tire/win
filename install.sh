#!/usr/bin/env bash
# Cài máy điều khiển winops (Ubuntu/Debian và bản phái sinh). Chạy bằng user thường; script tự gọi sudo.
set -euo pipefail

repo="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
key="$HOME/.ssh/winops"
step() { printf '\n==> %s\n' "$*"; }

[[ $EUID -ne 0 ]] || { echo "Đừng chạy bằng sudo: key và CLI phải thuộc user của bạn." >&2; exit 1; }
. /etc/os-release
case "$ID ${ID_LIKE:-}" in
    *ubuntu*) distro=ubuntu; codename="${UBUNTU_CODENAME:-${VERSION_CODENAME:-}}" ;;
    *debian*) distro=debian; codename="${VERSION_CODENAME:-}" ;;
    *) echo "Chỉ hỗ trợ Ubuntu/Debian và bản phái sinh." >&2; exit 1 ;;
esac

step "Gói hệ thống"
sudo apt-get update
sudo apt-get install -y python3-venv openssh-client curl

if ! command -v tailscale >/dev/null; then
    step "Tailscale từ kho chính thức (có chữ ký)"
    base="https://pkgs.tailscale.com/stable/$distro/$codename"
    curl -fsSL "$base.noarmor.gpg" | sudo tee /usr/share/keyrings/tailscale-archive-keyring.gpg >/dev/null
    curl -fsSL "$base.tailscale-keyring.list" | sudo tee /etc/apt/sources.list.d/tailscale.list >/dev/null
    sudo apt-get update
    sudo apt-get install -y tailscale
fi

step "CLI winops và Ansible (trong $repo/.venv)"
[[ -x "$repo/.venv/bin/pip" ]] || python3 -m venv "$repo/.venv"
"$repo/.venv/bin/pip" install -q -e "$repo[ansible]"
"$repo/.venv/bin/ansible-galaxy" collection install -r "$repo/ansible/requirements.yml" ||
    echo "CẢNH BÁO: chưa cài được ansible.windows (Galaxy lỗi?). Chạy lại ./install.sh sau." >&2
mkdir -p "$HOME/.local/bin"
ln -sfn "$repo/.venv/bin/winops" "$HOME/.local/bin/winops"
ln -sfn "$repo/.venv/bin/winops-mcp" "$HOME/.local/bin/winops-mcp"
[[ -f "$repo/ansible/inventory.yml" ]] || cp "$repo/ansible/inventory.example.yml" "$repo/ansible/inventory.yml"

if [[ ! -f "$key" ]]; then
    step "Tạo SSH key (nên đặt passphrase)"
    mkdir -p -m 700 "$HOME/.ssh"
    ssh-keygen -t ed25519 -f "$key" -C winops-controller
fi

step "Đăng nhập Tailscale"
if ! tailscale status >/dev/null 2>&1; then
    sudo tailscale up --advertise-tags=tag:linux-controller ||
        echo "CẢNH BÁO: dán tailscale/acl.example.json vào Access controls rồi chạy lại ./install.sh" >&2
else
    echo "Tailscale đã đăng nhập, giữ nguyên. Máy này cần tag:linux-controller."
fi

step "Xong. Lấy lệnh cài cho máy Windows bằng: winops win-command"
[[ ":$PATH:" == *":$HOME/.local/bin:"* ]] || echo 'Thêm vào PATH: export PATH="$HOME/.local/bin:$PATH"'
