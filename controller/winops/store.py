"""Lưu trữ SQLite dùng chung cho Discord Bot, MCP Server và CLI: bảng `nodes` (tự động đăng ký) và `tasks`."""

from __future__ import annotations

import json
import os
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

ONLINE_TTL_SECONDS = 180  # Quá 3 phút không có heartbeat -> coi là offline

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
"""


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def db_path() -> Path:
    default = Path.home() / ".local/state/winops/winops.db"
    return Path(os.environ.get("WINOPS_DB") or default)


@contextmanager
def connect():
    path = db_path()
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    path.touch(mode=0o600, exist_ok=True)
    conn = sqlite3.connect(path, timeout=30)
    conn.row_factory = sqlite3.Row
    try:
        conn.executescript(SCHEMA)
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
        existing = conn.execute("SELECT first_seen_utc FROM nodes WHERE name=?", (name,)).fetchone()
        first_seen = existing["first_seen_utc"] if existing else now
        is_new = existing is None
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
                name,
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
    node = get_node(name)
    assert node is not None
    node["is_new"] = is_new
    return node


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
    status = "done" if ok else "failed"
    with connect() as conn:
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


def get_task(task_id: str) -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM tasks WHERE task_id=?", (task_id,)).fetchone()
    if row is None:
        return None
    item = dict(row)
    item["params"] = json.loads(item["params"] or "{}")
    item["result_data"] = json.loads(item["result_data"]) if item["result_data"] else None
    item["ok"] = None if item["ok"] is None else bool(item["ok"])
    return item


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
    out = []
    for row in rows:
        item = dict(row)
        item["params"] = json.loads(item["params"] or "{}")
        item["result_data"] = json.loads(item["result_data"]) if item["result_data"] else None
        item["ok"] = None if item["ok"] is None else bool(item["ok"])
        out.append(item)
    return out


def is_approval_expired(task: dict[str, Any], ttl_minutes: int = 30) -> bool:
    created = datetime.fromisoformat(task["created_utc"])
    return datetime.now(timezone.utc) - created > timedelta(minutes=ttl_minutes)
