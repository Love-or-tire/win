"""Đọc inventory.yml và ghép trạng thái từ `tailscale status --json`."""

import json
import os
import subprocess
from pathlib import Path

import yaml


def ansible_dir() -> Path:
    """Thư mục ansible/: lấy từ WINOPS_ANSIBLE_DIR, mặc định theo cây mã nguồn (cài `pip -e`)."""
    path = Path(os.environ.get("WINOPS_ANSIBLE_DIR") or Path(__file__).resolve().parents[2] / "ansible")
    if not (path / "inventory.yml").is_file():
        raise FileNotFoundError(f"Không thấy {path}/inventory.yml. Đặt WINOPS_ANSIBLE_DIR.")
    return path


def load_hosts() -> dict[str, dict]:
    """Trả về {tên_host: {"groups": [...], "vars": {...}}}."""
    data = yaml.safe_load((ansible_dir() / "inventory.yml").read_text(encoding="utf-8")) or {}
    hosts: dict[str, dict] = {}

    def walk(name: str, node: dict, parents: list[str], inherited: dict) -> None:
        node = node or {}
        groups = parents if name == "all" else [*parents, name]
        merged = {**inherited, **(node.get("vars") or {})}
        for host, host_vars in (node.get("hosts") or {}).items():
            entry = hosts.setdefault(host, {"groups": [], "vars": {}})
            entry["groups"] += [g for g in groups if g not in entry["groups"]]
            entry["vars"].update({**merged, **(host_vars or {})})
        for child, child_node in (node.get("children") or {}).items():
            walk(child, child_node, groups, merged)

    for name, node in data.items():
        walk(name, node, [], {})
    return hosts


def valid_targets() -> set[str]:
    hosts = load_hosts()
    return set(hosts) | {g for h in hosts.values() for g in h["groups"]}


def tailscale_peers() -> dict[str, dict] | None:
    """{dns_name: {"online", "ip"}}; None nếu không hỏi được Tailscale."""
    try:
        proc = subprocess.run(
            ["tailscale", "status", "--json"], capture_output=True, text=True,
            timeout=10, check=True, stdin=subprocess.DEVNULL,
        )
        status = json.loads(proc.stdout)
    except (OSError, subprocess.SubprocessError, ValueError):
        return None
    peers = {}
    for node in [status.get("Self"), *(status.get("Peer") or {}).values()]:
        if not node:
            continue
        ips = node.get("TailscaleIPs") or []
        peers[node.get("DNSName", "").rstrip(".").lower()] = {
            "online": bool(node.get("Online")),
            "ip": next((ip for ip in ips if "." in ip), ""),
        }
    return peers


def list_nodes() -> list[dict]:
    peers = tailscale_peers()
    nodes = []
    for name, host in sorted(load_hosts().items()):
        dns = str(host["vars"].get("ansible_host", name)).rstrip(".")
        if peers is None:
            peer, state = {}, "unknown"
        else:
            peer = peers.get(dns.lower(), {})
            state = ("online" if peer["online"] else "offline") if peer else "not-in-tailnet"
        nodes.append({
            "name": name, "magicdns": dns, "ip": peer.get("ip", ""),
            "groups": host["groups"], "tags": host["vars"].get("node_tags", []), "status": state,
        })
    return nodes
