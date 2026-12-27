"""Ghi mỗi kết quả theo host ra một dòng JSON (đường dẫn trong biến WINOPS_EVENTS)."""

import json
import os

from ansible.plugins.callback import CallbackBase


class CallbackModule(CallbackBase):
    CALLBACK_VERSION = 2.0
    CALLBACK_TYPE = "aggregate"
    CALLBACK_NAME = "winops_jsonl"
    CALLBACK_NEEDS_ENABLED = True

    def _record(self, result, status):
        path = os.environ.get("WINOPS_EVENTS")
        if not path:
            return
        data = getattr(result, "result", None)
        if data is None:
            data = result._result
        host = getattr(result, "host", None) or result._host
        task = getattr(result, "task", None) or result._task
        if data.get("_ansible_no_log") or getattr(task, "no_log", False):
            data = {"censored": True}
        stderr = data.get("stderr") or data.get("host_err") or ""
        if status in ("failed", "unreachable"):
            stderr = "\n".join(filter(None, [stderr, str(data.get("msg", ""))]))
        event = {
            "host": host.get_name(),
            "task": task.get_name(),
            "status": status,
            "changed": bool(data.get("changed")),
            "stdout": data.get("stdout") or data.get("host_out") or "",
            "stderr": stderr,
            "msg": data.get("msg"),
            "result": data,
        }
        with open(path, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(event, default=str, ensure_ascii=False) + "\n")

    def v2_runner_on_ok(self, result):
        self._record(result, "ok")

    def v2_runner_on_failed(self, result, ignore_errors=False):
        self._record(result, "failed")

    def v2_runner_on_unreachable(self, result):
        self._record(result, "unreachable")

    def v2_runner_on_skipped(self, result):
        self._record(result, "skipped")
