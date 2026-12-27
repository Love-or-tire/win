"""Sinh lệnh cài một dòng cho Windows và thêm máy vào inventory."""

import hashlib
import re
import subprocess
from pathlib import Path

import yaml

from . import inventory

SCRIPT = "scripts/setup-win-openssh.ps1"
DISCORD_AGENT_SCRIPT = "scripts/install-discord-agent.ps1"
WEBHOOK_RE = re.compile(
    r"^https://(ptb\.|canary\.)?(discord\.com|discordapp\.com)/api/webhooks/\d+/[A-Za-z0-9._-]+$"
)
NODE_NAME_RE = re.compile(r"^[A-Za-z0-9_.-]{1,63}$")


def _git(repo: Path, *args: str) -> str:
    proc = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True,
                          stdin=subprocess.DEVNULL)
    if proc.returncode != 0:
        raise ValueError(f"git {' '.join(args)} lỗi: {proc.stderr.strip()}")
    return proc.stdout.strip()


def _resolve_repo_and_commit(repo: Path, script: str, slug: str | None) -> tuple[str, str, str]:
    if _git(repo, "status", "--porcelain", "--", script):
        raise ValueError(f"{script} có thay đổi chưa commit: commit và push trước.")
    if slug is None:
        url = _git(repo, "remote", "get-url", "origin")
        match = re.search(r"github\.com[:/]([^/]+/[^/]+?)(\.git)?/?$", url)
        if not match:
            raise ValueError("origin không phải kho GitHub; dùng --repo owner/ten.")
        slug = match.group(1)
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", slug):
        raise ValueError(f"--repo phải có dạng owner/ten: {slug!r}")
    commit = _git(repo, "rev-parse", "HEAD")
    digest = hashlib.sha256((repo / script).read_bytes()).hexdigest().upper()
    return slug, commit, digest


def _ps_quote(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def validate_webhook_url(webhook_url: str) -> str:
    cleaned = webhook_url.strip()
    if not WEBHOOK_RE.fullmatch(cleaned):
        raise ValueError(
            "Discord Webhook URL không hợp lệ. Phải có dạng https://discord.com/api/webhooks/<id>/<token>."
        )
    return cleaned


def discord_agent_command(
    webhook_url: str,
    slug: str | None = None,
    interval_minutes: int = 5,
    node_name: str | None = None,
) -> str:
    """Lệnh PowerShell một dòng cài Windows Background Heartbeat Agent (kiểm SHA256 đúng commit)."""
    cleaned_webhook = validate_webhook_url(webhook_url)
    if not (1 <= interval_minutes <= 1440):
        raise ValueError("interval_minutes phải trong khoảng 1..1440.")
    if node_name is not None and not NODE_NAME_RE.fullmatch(node_name):
        raise ValueError(f"node_name không hợp lệ: {node_name!r}")

    repo = inventory.ansible_dir().parent
    resolved_slug, commit, digest = _resolve_repo_and_commit(repo, DISCORD_AGENT_SCRIPT, slug)
    extra = f" -IntervalMinutes {interval_minutes}"
    if node_name:
        extra += f" -NodeName {_ps_quote(node_name)}"
    return (
        f"$a=\"$env:TEMP\\winops-discord-agent.ps1\"; "
        f"iwr -UseBasicParsing https://raw.githubusercontent.com/{resolved_slug}/{commit}/{DISCORD_AGENT_SCRIPT} -OutFile $a; "
        f"if((Get-FileHash $a -Algorithm SHA256).Hash -ne '{digest}'){{throw 'Sai checksum, không chạy'}}; "
        f"powershell -ExecutionPolicy Bypass -File $a -WebhookUrl {_ps_quote(cleaned_webhook)}{extra}"
    )


def windows_command(
    pubkey_file: Path,
    slug: str | None = None,
    extra: list[str] | None = None,
    discord_webhook: str | None = None,
    heartbeat_minutes: int = 5,
) -> str:
    """Lệnh PowerShell: tải script đúng commit, kiểm SHA256 của BẢN TRÊN MÁY NÀY, rồi mới chạy."""
    repo = inventory.ansible_dir().parent
    resolved_slug, commit, digest = _resolve_repo_and_commit(repo, SCRIPT, slug)
    key = pubkey_file.read_text(encoding="utf-8").strip()
    if not key.startswith(("ssh-", "ecdsa-", "sk-")) or "\n" in key:
        raise ValueError(f"{pubkey_file} không phải file public key.")
    args = "".join(f" {item}" for item in extra or [])
    base = (
        f"$f=\"$env:TEMP\\winops-setup.ps1\"; "
        f"iwr -UseBasicParsing https://raw.githubusercontent.com/{resolved_slug}/{commit}/{SCRIPT} -OutFile $f; "
        f"if((Get-FileHash $f -Algorithm SHA256).Hash -ne '{digest}'){{throw 'Sai checksum, không chạy'}}; "
        f"powershell -ExecutionPolicy Bypass -File $f -PubKey {_ps_quote(key)}{args}"
    )
    if discord_webhook:
        agent_cmd = discord_agent_command(
            discord_webhook,
            slug=resolved_slug,
            interval_minutes=heartbeat_minutes,
        )
        return f"{base}; {agent_cmd}"
    return base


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
