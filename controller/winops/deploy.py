"""Sinh lệnh 1 dòng cài Windows Agent (bản gọn mặc định, hoặc bản strict kiểm SHA256)."""

from __future__ import annotations

import hashlib
import os
import re
import subprocess
from pathlib import Path

from . import protocol, signing

AGENT_SCRIPT = "scripts/install-win-agent.ps1"


def repo_root() -> Path:
    return Path(os.environ.get("WINOPS_REPO_DIR") or Path(__file__).resolve().parents[2])


def _git(repo: Path, *args: str) -> str:
    proc = subprocess.run(
        ["git", "-C", str(repo), *args],
        capture_output=True,
        text=True,
        stdin=subprocess.DEVNULL,
    )
    if proc.returncode != 0:
        raise ValueError(f"git {' '.join(args)} lỗi: {proc.stderr.strip()}")
    return proc.stdout.strip()


def _ps_quote(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def _resolve_slug(repo: Path, slug: str | None) -> str:
    if slug is None:
        url = _git(repo, "remote", "get-url", "origin")
        match = re.search(r"github\.com[:/]([^/]+/[^/]+?)(\.git)?/?$", url)
        if not match:
            raise ValueError("origin không phải kho GitHub; dùng --repo owner/ten.")
        slug = match.group(1)
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", slug):
        raise ValueError(f"--repo phải có dạng owner/ten: {slug!r}")
    return slug


def windows_install_command(
    *,
    bot_token: str,
    channel_id: str | int,
    slug: str | None = None,
    poll_seconds: int = 3,
    heartbeat_seconds: int = 60,
    node_name: str | None = None,
    enable_rdp: bool = False,
    strict: bool = False,
    use_npm: bool = False,
) -> str:
    """Sinh 1 dòng lệnh PowerShell cài đặt Windows Agent chạy nền (không cửa sổ đen)."""
    token = bot_token.strip()
    if not token or "." not in token:
        raise ValueError("bot_token không hợp lệ.")
    chan = str(channel_id).strip()
    if not chan.isdigit():
        raise ValueError(f"channel_id phải là số nguyên dương: {channel_id!r}")
    if not (2 <= poll_seconds <= 300):
        raise ValueError("poll_seconds phải trong khoảng 2..300.")
    if not (15 <= heartbeat_seconds <= 3600):
        raise ValueError("heartbeat_seconds phải trong khoảng 15..3600.")
    if node_name is not None:
        node_name = protocol.validate_node_name(node_name)

    repo = repo_root()
    resolved_slug = _resolve_slug(repo, slug)

    extra = ""
    if enable_rdp:
        extra += " -rdp"
    if poll_seconds != 3:
        extra += f" -PollSeconds {poll_seconds}"
    if heartbeat_seconds != 60:
        extra += f" -HeartbeatSeconds {heartbeat_seconds}"
    if node_name:
        extra += f" -n {_ps_quote(node_name)}"

    # Public key để agent xác minh chữ ký lệnh; private key chỉ nằm trên máy này.
    extra += f" -SigningKeyXml {_ps_quote(signing.public_key_xml())}"

    if use_npm:
        return f"npx -y github:{resolved_slug} -t {_ps_quote(token)} -c {chan}{extra}"

    if not strict:
        return (
            f"irm https://raw.githubusercontent.com/{resolved_slug}/main/i.ps1 -Out $env:TEMP\\i.ps1; "
            f"powershell -ep bypass $env:TEMP\\i.ps1 -t {_ps_quote(token)} -c {chan}{extra}"
        )

    if _git(repo, "status", "--porcelain", "--", AGENT_SCRIPT):
        raise ValueError(f"{AGENT_SCRIPT} có thay đổi chưa commit: commit và push trước.")
    commit = _git(repo, "rev-parse", "HEAD")
    digest = hashlib.sha256((repo / AGENT_SCRIPT).read_bytes()).hexdigest().upper()
    return (
        f"$a=\"$env:TEMP\\winops-install.ps1\"; "
        f"iwr -UseBasicParsing https://raw.githubusercontent.com/{resolved_slug}/{commit}/{AGENT_SCRIPT} -OutFile $a; "
        f"if((Get-FileHash $a -Algorithm SHA256).Hash -ne '{digest}'){{throw 'Sai checksum, không chạy'}}; "
        f"powershell -ExecutionPolicy Bypass -File $a -t {_ps_quote(token)} -c {chan}{extra}"
    )
