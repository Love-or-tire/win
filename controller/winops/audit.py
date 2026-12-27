"""Audit log SQLite: mỗi lần chạy một dòng trong `tasks`, kết quả từng host trong `host_results`."""

import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS tasks (
    task_id        TEXT PRIMARY KEY,
    parent_id      TEXT,
    created_utc    TEXT NOT NULL,
    finished_utc   TEXT,
    caller         TEXT NOT NULL,
    playbook       TEXT NOT NULL,
    target         TEXT NOT NULL,
    params         TEXT NOT NULL,
    dry_run        INTEGER NOT NULL,
    confirm_status TEXT NOT NULL,
    fingerprint    TEXT NOT NULL,
    exit_code      INTEGER,
    stdout         TEXT,
    stderr         TEXT
);
CREATE TABLE IF NOT EXISTS host_results (
    task_id TEXT NOT NULL REFERENCES tasks(task_id),
    host    TEXT NOT NULL,
    step    TEXT NOT NULL,
    status  TEXT NOT NULL,
    changed INTEGER NOT NULL,
    stdout  TEXT,
    stderr  TEXT,
    result  TEXT
);
CREATE INDEX IF NOT EXISTS host_results_task ON host_results(task_id);
"""


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def db_path() -> Path:
    default = Path.home() / ".local/state/winops/audit.db"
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


def start_task(**fields) -> None:
    fields = {**fields, "created_utc": utcnow(), "params": json.dumps(fields["params"], sort_keys=True)}
    cols = ", ".join(fields)
    marks = ", ".join("?" for _ in fields)
    with connect() as conn:
        conn.execute(f"INSERT INTO tasks ({cols}) VALUES ({marks})", list(fields.values()))


def finish_task(task_id: str, exit_code: int, stdout: str, stderr: str, events: list[dict]) -> None:
    with connect() as conn:
        conn.execute(
            "UPDATE tasks SET finished_utc=?, exit_code=?, stdout=?, stderr=? WHERE task_id=?",
            (utcnow(), exit_code, stdout, stderr, task_id),
        )
        conn.executemany(
            "INSERT INTO host_results VALUES (?,?,?,?,?,?,?,?)",
            [
                (task_id, e["host"], e["task"], e["status"], int(e["changed"]), e["stdout"],
                 e["stderr"], json.dumps(e["result"], default=str, ensure_ascii=False))
                for e in events
            ],
        )


def set_confirm(task_id: str, status: str, expected: str | None = None) -> bool:
    """Đổi trạng thái xác nhận; với `expected` thì chỉ đổi nếu đang đúng trạng thái đó (nguyên tử)."""
    sql, args = "UPDATE tasks SET confirm_status=? WHERE task_id=?", [status, task_id]
    if expected is not None:
        sql += " AND confirm_status=?"
        args.append(expected)
    with connect() as conn:
        return conn.execute(sql, args).rowcount == 1


def get_task(task_id: str) -> dict | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM tasks WHERE task_id=?", (task_id,)).fetchone()
        if row is None:
            return None
        hosts = conn.execute(
            "SELECT host, step, status, changed, stdout, stderr, result FROM host_results "
            "WHERE task_id=? ORDER BY rowid", (task_id,),
        ).fetchall()
    task = dict(row)
    task["params"] = json.loads(task["params"])
    task["hosts"] = [{**dict(h), "result": json.loads(h["result"])} for h in hosts]
    return task


def history(limit: int = 20) -> list[dict]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT task_id, created_utc, caller, playbook, target, params, dry_run, confirm_status, exit_code "
            "FROM tasks ORDER BY created_utc DESC, rowid DESC LIMIT ?", (limit,),
        ).fetchall()
    return [dict(r) for r in rows]
