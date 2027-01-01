"""Lưu trữ SQLite dùng chung cho Discord Bot, MCP Server và CLI (WAL mode, hỗ trợ đa tiến trình)."""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ONLINE_TTL_SECONDS = 180  # Quá 3 phút không có heartbeat -> coi là offline
MAX_TASK_HISTORY = 2000

SCHEMA = """
CREATE TABLE IF NOT EXISTS nodes (
    name           TEXT PRIMARY KEY,
    os_name        TEXT DEFAULT '',
    local_ip       TEXT DEFAULT '',
    cpu_pct        REAL DEFAULT 0,
    ram_pct        REAL DEFAULT 0,
    ram_used_gb    REAL DEFAULT 0,
    ram_total_gb   REAL DEFAULT 0,
    disk_used_pct  REAL DEFAULT 0,
    disk_free_gb   REAL DEFAULT 0,
    disk_total_gb  REAL DEFAULT 0,
    uptime         TEXT DEFAULT '',
    rdp_enabled    INTEGER DEFAULT 0,
    first_seen_utc TEXT NOT NULL,
    last_seen_utc  TEXT NOT NULL,
    meta           TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS tasks (
    task_id        TEXT PRIMARY KEY,
    created_utc    TEXT NOT NULL,
    finished_utc   TEXT,
    caller         TEXT NOT NULL,
    target         TEXT NOT NULL,
    action         TEXT NOT NULL,
    params         TEXT NOT NULL DEFAULT '{}',
    status         TEXT NOT NULL,
    ok             INTEGER,
    result_node    TEXT,
    result_data    TEXT,
    error          TEXT
);
CREATE INDEX IF NOT EXISTS tasks_created ON tasks(created_utc DESC);
CREATE INDEX IF NOT EXISTS tasks_status ON tasks(status, created_utc DESC);
"""

_INIT_LOCK = threading.Lock()
_INITIALIZED_PATHS: set[Path] = set()


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def db_path() -> Path:
    default = Path.home() / ".local/state/winops/winops.db"
    return Path(os.environ.get("WINOPS_DB") or default).resolve()


def _ensure_initialized(path: Path) -> None:
    if path in _INITIALIZED_PATHS and path.exists():
        return
    with _INIT_LOCK:
        if path in _INITIALIZED_PATHS and path.exists():
            return
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        path.touch(mode=0o600, exist_ok=True)
        conn = sqlite3.connect(path, timeout=30)
        try:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute("PRAGMA synchronous=NORMAL;")
            conn.execute("PRAGMA busy_timeout=15000;")
            conn.executescript(SCHEMA)
        finally:
            conn.close()
        _INITIALIZED_PATHS.add(path)


@contextmanager
def connect():
    path = db_path()
    _ensure_initialized(path)
    conn = sqlite3.connect(path, timeout=30)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA busy_timeout=15000;")
        with conn:
            yield conn
    finally:
        conn.close()


def upsert_node(payload: dict[str, Any]) -> dict[str, Any]:
    """Tự động đăng ký hoặc cập nhật thông tin máy Windows khi nhận HELLO/HEARTBEAT từ Discord."""
    name = str(payload.get("node") or "").strip()
    if not name:
        raise ValueError("Payload thiếu tên máy ('node').")
    now = utcnow()
    meta_json = json.dumps(payload, ensure_ascii=False)
    with connect() as conn:
        existing = conn.execute(
            "SELECT name, first_seen_utc, last_seen_utc FROM nodes WHERE lower(name)=lower(?)", (name,)
        ).fetchone()
        canonical_name = existing["name"] if existing else name
        first_seen = existing["first_seen_utc"] if existing else now
        is_new = existing is None
        was_online = False
        if existing is not None:
            try:
                last = datetime.fromisoformat(existing["last_seen_utc"])
                if last.tzinfo is None:
                    last = last.replace(tzinfo=timezone.utc)
                was_online = (datetime.now(timezone.utc) - last).total_seconds() <= ONLINE_TTL_SECONDS
            except Exception:
                was_online = False
        conn.execute(
            """
            INSERT INTO nodes (
                name, os_name, local_ip, cpu_pct, ram_pct, ram_used_gb, ram_total_gb,
                disk_used_pct, disk_free_gb, disk_total_gb, uptime, rdp_enabled,
                first_seen_utc, last_seen_utc, meta
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(name) DO UPDATE SET
                os_name=excluded.os_name,
                local_ip=excluded.local_ip,
                cpu_pct=excluded.cpu_pct,
                ram_pct=excluded.ram_pct,
                ram_used_gb=excluded.ram_used_gb,
                ram_total_gb=excluded.ram_total_gb,
                disk_used_pct=excluded.disk_used_pct,
                disk_free_gb=excluded.disk_free_gb,
                disk_total_gb=excluded.disk_total_gb,
                uptime=excluded.uptime,
                rdp_enabled=excluded.rdp_enabled,
                last_seen_utc=excluded.last_seen_utc,
                meta=excluded.meta
            """,
            (
                canonical_name,
                str(payload.get("os", "")),
                str(payload.get("ip", "")),
                float(payload.get("cpu_pct", 0) or 0),
                float(payload.get("ram_pct", 0) or 0),
                float(payload.get("ram_used_gb", 0) or 0),
                float(payload.get("ram_total_gb", 0) or 0),
                float(payload.get("disk_used_pct", 0) or 0),
                float(payload.get("disk_free_gb", 0) or 0),
                float(payload.get("disk_total_gb", 0) or 0),
                str(payload.get("uptime", "")),
                1 if payload.get("rdp_enabled") else 0,
                first_seen,
                now,
                meta_json,
            ),
        )
    node = get_node(canonical_name)
    assert node is not None
    node["is_new"] = is_new
    node["was_online"] = was_online
    return node


def remove_node(name: str) -> bool:
    """Xóa một máy Windows khỏi danh sách quản lý."""
    with connect() as conn:
        return conn.execute("DELETE FROM nodes WHERE lower(name)=lower(?)", (name.strip(),)).rowcount > 0


def _hydrate_node(row: sqlite3.Row) -> dict[str, Any]:
    item = dict(row)
    last = datetime.fromisoformat(item["last_seen_utc"])
    age = (datetime.now(timezone.utc) - last).total_seconds()
    item["online"] = age <= ONLINE_TTL_SECONDS
    item["status"] = "online" if item["online"] else "offline"
    item["last_seen_ago_sec"] = max(0, int(age))
    item["rdp_enabled"] = bool(item["rdp_enabled"])
    try:
        item["meta"] = json.loads(item["meta"])
    except ValueError:
        item["meta"] = {}
    m = item["meta"] if isinstance(item["meta"], dict) else {}
    item["os_version"] = str(m.get("os_version", "") or "")
    item["arch"] = str(m.get("arch", "") or "")
    item["user"] = str(m.get("user", "") or "")
    item["domain"] = str(m.get("domain", "") or "")
    return item


def get_node(name: str) -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM nodes WHERE lower(name)=lower(?)", (name,)).fetchone()
    return _hydrate_node(row) if row else None


def list_nodes() -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute("SELECT * FROM nodes ORDER BY lower(name)").fetchall()
    return [_hydrate_node(r) for r in rows]


def create_task(
    *,
    caller: str,
    target: str,
    action: str,
    params: dict[str, Any] | None = None,
    status: str = "queued",
) -> dict[str, Any]:
    task_id = uuid.uuid4().hex[:12]
    now = utcnow()
    with connect() as conn:
        conn.execute(
            """
            INSERT INTO tasks (task_id, created_utc, caller, target, action, params, status)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (task_id, now, caller, target, action, json.dumps(params or {}, ensure_ascii=False), status),
        )
        # Tự động dọn bớt lịch sử quá cũ để DB luôn gọn nhẹ
        conn.execute(
            """
            DELETE FROM tasks WHERE rowid NOT IN (
                SELECT rowid FROM tasks ORDER BY created_utc DESC, rowid DESC LIMIT ?
            )
            """,
            (MAX_TASK_HISTORY,),
        )
    task = get_task(task_id)
    assert task is not None
    return task


def set_task_status(task_id: str, status: str, *, expected: str | None = None) -> bool:
    sql, args = "UPDATE tasks SET status=? WHERE task_id=?", [status, task_id]
    if expected is not None:
        sql += " AND status=?"
        args.append(expected)
    with connect() as conn:
        return conn.execute(sql, args).rowcount == 1


def complete_task(
    task_id: str,
    *,
    node: str,
    ok: bool,
    data: Any = None,
    error: str | None = None,
) -> bool:
    """Ghi kết quả trả về từ máy Windows; nếu target='all', tự động gộp kết quả của nhiều máy."""
    with connect() as conn:
        row = conn.execute(
            "SELECT target, ok, result_node, result_data FROM tasks WHERE task_id=?", (task_id,)
        ).fetchone()
        if row is None:
            return False

        if str(row["target"]).lower() == "all":
            existing_map: dict[str, Any] = {}
            if row["result_data"]:
                try:
                    parsed = json.loads(row["result_data"])
                    if isinstance(parsed, dict):
                        existing_map = parsed
                except ValueError:
                    existing_map = {}
            existing_map[node] = {"ok": ok, "data": data, "error": error}
            all_ok = all(bool(v.get("ok")) for v in existing_map.values())
            nodes_joined = ", ".join(sorted(existing_map))
            status = "done" if all_ok else "partial_failed"
            cur = conn.execute(
                """
                UPDATE tasks
                SET finished_utc=?, status=?, ok=?, result_node=?, result_data=?, error=?
                WHERE task_id=?
                """,
                (
                    utcnow(),
                    status,
                    1 if all_ok else 0,
                    nodes_joined,
                    json.dumps(existing_map, ensure_ascii=False),
                    None if all_ok else "Một số máy báo lỗi",
                    task_id,
                ),
            )
            return cur.rowcount == 1

        status = "done" if ok else "failed"
        cur = conn.execute(
            """
            UPDATE tasks
            SET finished_utc=?, status=?, ok=?, result_node=?, result_data=?, error=?
            WHERE task_id=?
            """,
            (
                utcnow(),
                status,
                1 if ok else 0,
                node,
                json.dumps(data, ensure_ascii=False) if data is not None else None,
                error,
                task_id,
            ),
        )
        return cur.rowcount == 1


def _hydrate_task(row: sqlite3.Row) -> dict[str, Any]:
    item = dict(row)
    item["params"] = json.loads(item["params"] or "{}")
    item["result_data"] = json.loads(item["result_data"]) if item["result_data"] else None
    item["ok"] = None if item["ok"] is None else bool(item["ok"])
    return item


def get_task(task_id: str) -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM tasks WHERE task_id=?", (task_id,)).fetchone()
    return _hydrate_task(row) if row else None


def list_tasks(limit: int = 20, *, status: str | None = None) -> list[dict[str, Any]]:
    sql = "SELECT * FROM tasks"
    args: list[Any] = []
    if status is not None:
        sql += " WHERE status=?"
        args.append(status)
    sql += " ORDER BY created_utc DESC, rowid DESC LIMIT ?"
    args.append(limit)
    with connect() as conn:
        rows = conn.execute(sql, args).fetchall()
    return [_hydrate_task(r) for r in rows]
