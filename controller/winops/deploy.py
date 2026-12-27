"""Sinh lệnh cài một dòng cho Windows và thêm máy vào inventory."""

import hashlib
import re
import subprocess
from pathlib import Path

import yaml

from . import inventory

SCRIPT = "scripts/setup-win-openssh.ps1"


def _git(repo: Path, *args: str) -> str:
    proc = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True,
                          stdin=subprocess.DEVNULL)
    if proc.returncode != 0:
        raise ValueError(f"git {' '.join(args)} lỗi: {proc.stderr.strip()}")
    return proc.stdout.strip()


def windows_command(pubkey_file: Path, slug: str | None = None, extra: list[str] | None = None) -> str:
    """Lệnh PowerShell: tải script đúng commit, kiểm SHA256 của BẢN TRÊN MÁY NÀY, rồi mới chạy."""
    repo = inventory.ansible_dir().parent
    if _git(repo, "status", "--porcelain", "--", SCRIPT):
        raise ValueError(f"{SCRIPT} có thay đổi chưa commit: commit và push trước.")
    if slug is None:
        url = _git(repo, "remote", "get-url", "origin")
        match = re.search(r"github\.com[:/]([^/]+/[^/]+?)(\.git)?/?$", url)
        if not match:
            raise ValueError("origin không phải kho GitHub; dùng --repo owner/ten.")
        slug = match.group(1)
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", slug):
        raise ValueError(f"--repo phải có dạng owner/ten: {slug!r}")
    commit = _git(repo, "rev-parse", "HEAD")
    digest = hashlib.sha256((repo / SCRIPT).read_bytes()).hexdigest().upper()
    key = pubkey_file.read_text(encoding="utf-8").strip()
    if not key.startswith(("ssh-", "ecdsa-", "sk-")) or "\n" in key:
        raise ValueError(f"{pubkey_file} không phải file public key.")
    args = "".join(f" {item}" for item in extra or [])
    return (
        f"$f=\"$env:TEMP\\winops-setup.ps1\"; "
        f"iwr -UseBasicParsing https://raw.githubusercontent.com/{slug}/{commit}/{SCRIPT} -OutFile $f; "
        f"if((Get-FileHash $f -Algorithm SHA256).Hash -ne '{digest}'){{throw 'Sai checksum, không chạy'}}; "
        f"powershell -ExecutionPolicy Bypass -File $f -PubKey '{key.replace(chr(39), chr(39) * 2)}'{args}"
    )


def add_node(name: str, group: str, user: str) -> str:
    """Thêm một máy đã có trong Tailnet vào inventory.yml. Trả về tên MagicDNS."""
    for label, value in (("tên máy", name), ("group", group), ("user", user)):
        if not re.fullmatch(r"[A-Za-z0-9_.-]{1,63}", value):
            raise ValueError(f"{label} không hợp lệ: {value!r}")
    peers = inventory.tailscale_peers()
    if peers is None:
        raise ValueError("Không hỏi được Tailscale (`tailscale status --json`).")
    found = [dns for dns in peers if dns.split(".")[0] == name.lower()]
    if len(found) != 1:
        raise ValueError(f"Không thấy máy {name!r} trong Tailnet.")
    path = inventory.ansible_dir() / "inventory.yml"
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    groups = data["all"]["children"]["windows"].setdefault("children", {}) or {}
    data["all"]["children"]["windows"]["children"] = groups
    node = groups.setdefault(group, {}) or {}
    groups[group] = node
    node["hosts"] = node.get("hosts") or {}
    node["hosts"][name] = {"ansible_host": found[0], "ansible_user": user}
    path.write_text(yaml.safe_dump(data, sort_keys=False, allow_unicode=True), encoding="utf-8")
    return found[0]
